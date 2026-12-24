import { EventEmitter } from 'events';
import {
    EVENTS,
    ItemError,
    ItemEvent,
    ItemProcessed,
    ItemProcessing,
    QueueSource,
    QueueSummary,
    Config,
    EventName,
    EventListenerMap,
    PromiseFunction,
    ThunkFunction,
} from './types';

type StopReason = NonNullable<QueueSummary['reason']>;

interface Unit<T, R> {
    run: () => Promise<R>;
    item?: T;
    hasItem: boolean;
}

/**
 * Bounded-concurrency promise queue.
 *
 * `start()` resolves with a summary once the queue drains, is cancelled, or is aborted.
 */
class PromiseQueue<T, R = T> extends EventEmitter {
    public static readonly EVENTS = EVENTS;

    #limit: number;

    #stopOnError: boolean;

    #items?: Array<T>;

    #thunks?: Array<ThunkFunction<R>>;

    #source?: QueueSource<T>;

    #promise?: PromiseFunction<T, R>;

    #cursor = 0;

    #sourceIterator?: AsyncIterator<unknown> | Iterator<unknown>;

    #running = 0;

    #processed = 0;

    #failed = 0;

    #stopping = false;

    #reason?: StopReason;

    #finished = false;

    #controller: AbortController;

    #userSignal?: AbortSignal;

    #started?: Promise<QueueSummary>;

    #resolveStart?: (summary: QueueSummary) => void;

    #pumpWaiters: Array<() => void> = [];

    #settled: Array<ItemEvent<T, R>> = [];

    #iteratorWaiters: Array<() => void> = [];

    #iteratorDone = false;

    constructor(config: Config<T, R>) {
        super();

        if (!config) throw new Error('Missing config parameter');

        const { concurrence } = config;
        if (!Number.isInteger(concurrence) || concurrence < 1) {
            throw new Error('concurrence must be an integer greater than 0');
        }

        const sources = [config.items, config.promises, config.source].filter(
            (candidate) => candidate !== undefined,
        );
        if (sources.length > 1) {
            throw new Error('Use only one of items, promises or source');
        }
        if (sources.length === 0) throw new Error('Missing items, promises or source');

        if (config.promises && config.promise) {
            throw new Error('Use promise with items or source, not with promises');
        }
        if ((config.items || config.source) && !config.promise) {
            throw new Error('Missing promise');
        }

        this.#limit = concurrence;
        this.#stopOnError = !!config.shouldStopOnError;
        this.#items = config.items ? Array.from(config.items) : undefined;
        this.#thunks = config.promises;
        this.#source = config.source;
        this.#promise = config.promise;

        this.#controller = new AbortController();
        this.#userSignal = config.signal;

        if (this.#userSignal) {
            if (this.#userSignal.aborted) this.#stop('aborted');
            else this.#userSignal.addEventListener('abort', this.#onUserAbort, { once: true });
        }
    }

    /** The signal this queue watches. `cancel()` aborts it, so both paths are one. */
    public get signal(): AbortSignal {
        return this.#userSignal ?? this.#controller.signal;
    }

    /**
     * Runs the queue. Resolves with the terminal summary when it drains, is cancelled
     * or is aborted. Never rejects. Calling it again returns the same in-flight promise.
     */
    public start(): Promise<QueueSummary> {
        if (this.#started) return this.#started;

        const started = new Promise<QueueSummary>((resolve) => {
            this.#resolveStart = resolve;
        });
        this.#started = started;

        if (this.#stopping || this.#userSignal?.aborted) {
            this.#finish();
        } else {
            this.#pump().catch((err: unknown) => {
                // Only reachable when the source iterator itself throws, not on item failure.
                this.#emit(EVENTS.ITEM_ERROR, { err });
                this.#reason ??= 'error';
                this.#finish();
            });
        }

        return started;
    }

    /** Stops scheduling new items. Items already in flight still settle. */
    public cancel(): void {
        this.#stop('cancelled');
    }

    public override on<E extends EventName>(event: E, listener: EventListenerMap<T, R>[E]): this;
    public override on(event: string | symbol, listener: (...args: any[]) => void): this;
    public override on(event: string | symbol, listener: (...args: any[]) => void): this {
        return super.on(event, listener);
    }

    public override once<E extends EventName>(event: E, listener: EventListenerMap<T, R>[E]): this;
    public override once(event: string | symbol, listener: (...args: any[]) => void): this;
    public override once(event: string | symbol, listener: (...args: any[]) => void): this {
        return super.once(event, listener);
    }

    public override off<E extends EventName>(event: E, listener: EventListenerMap<T, R>[E]): this;
    public override off(event: string | symbol, listener: (...args: any[]) => void): this;
    public override off(event: string | symbol, listener: (...args: any[]) => void): this {
        return super.off(event, listener);
    }

    public override emit(event: 'item_processing', payload: ItemProcessing<T>): boolean;
    public override emit(event: 'item_processed', payload: ItemProcessed<T, R>): boolean;
    public override emit(event: 'item_error', payload: ItemError<T>): boolean;
    public override emit(event: 'queue_processed', summary: QueueSummary): boolean;
    public override emit(event: string | symbol, ...args: any[]): boolean;
    public override emit(event: string | symbol, ...args: any[]): boolean {
        return super.emit(event, ...args);
    }

    /**
     * Results in completion order. Starts the queue if it has not started, so iterating is
     * enough on its own. Breaking out of the loop cancels the queue.
     */
    // eslint-disable-next-line generator-star-spacing
    public async* iterate(): AsyncGenerator<ItemEvent<T, R>, void, unknown> {
        try {
            this.start();
            for (;;) {
                if (this.#settled.length > 0) {
                    yield this.#settled.shift() as ItemEvent<T, R>;
                    continue;
                }
                if (this.#iteratorDone) return;
                await new Promise<void>((resolve) => {
                    this.#iteratorWaiters.push(resolve);
                });
            }
        } finally {
            if (!this.#finished) this.cancel();
        }
    }

    public [Symbol.asyncIterator](): AsyncGenerator<ItemEvent<T, R>, void, unknown> {
        return this.iterate();
    }

    #onUserAbort = (): void => {
        this.#stop('aborted');
    };

    #stop(reason: StopReason): void {
        if (this.#stopping) return;

        this.#stopping = true;
        this.#reason = reason;

        if (!this.#userSignal) this.#controller.abort();

        this.#wakePump();

        if (this.#started && this.#running === 0) this.#finish();
    }

    async #pump(): Promise<void> {
        while (!this.#finished) {
            while (!this.#stopping && this.#running < this.#limit) {
                const unit = await this.#nextUnit();
                if (!unit) break;
                this.#launch(unit);
            }

            if (this.#finished) break;
            if (this.#running === 0) {
                this.#finish();
                break;
            }

            await new Promise<void>((resolve) => {
                this.#pumpWaiters.push(resolve);
            });
        }
    }

    async #nextUnit(): Promise<Unit<T, R> | undefined> {
        if (this.#stopping) return undefined;

        if (this.#items) {
            if (this.#cursor >= this.#items.length) return undefined;

            const item = this.#items[this.#cursor] as T;
            this.#cursor += 1;

            const promise = this.#promise;
            if (!promise) return undefined;

            return { run: () => promise(item), item, hasItem: true };
        }

        if (this.#thunks) {
            if (this.#cursor >= this.#thunks.length) return undefined;

            const thunk = this.#thunks[this.#cursor];
            this.#cursor += 1;

            return { run: thunk, hasItem: false };
        }

        return this.#pullSource();
    }

    async #pullSource(): Promise<Unit<T, R> | undefined> {
        if (!this.#sourceIterator) this.#sourceIterator = this.#getIterator(this.#source);

        const step = await this.#sourceIterator.next();
        if (step.done) {
            this.#source = undefined;
            return undefined;
        }

        const promise = this.#promise;
        if (!promise) return undefined;

        const item = step.value as T;

        return { run: () => promise(item), item, hasItem: true };
    }

    // eslint-disable-next-line class-methods-use-this
    #getIterator(source?: QueueSource<T>): AsyncIterator<unknown> | Iterator<unknown> {
        if (!source) return { next: () => ({ done: true, value: undefined }) };
        if (Symbol.asyncIterator in (source as object)) {
            return (source as AsyncIterable<T>)[Symbol.asyncIterator]();
        }

        return (source as Iterable<T>)[Symbol.iterator]();
    }

    #launch(unit: Unit<T, R>): void {
        this.#running += 1;

        const payload: ItemProcessing<T> = unit.hasItem ? { item: unit.item } : {};
        this.#emit(EVENTS.ITEM_PROCESSING, payload);

        Promise.resolve()
            .then(unit.run)
            .then(
                (res: R) => this.#settle(unit, res, undefined),
                (err: unknown) => this.#settle(unit, undefined, err),
            )
            .then(() => {
                this.#running -= 1;
                this.#wakePump();
            });
    }

    #settle(unit: Unit<T, R>, res: R | undefined, err: unknown): void {
        const itemPayload = unit.hasItem ? { item: unit.item } : {};

        if (err === undefined) {
            this.#processed += 1;
            const value: ItemProcessed<T, R> = { ...itemPayload, res: res as R };
            this.#settled.push({ event: 'item_processed', value });
            this.#emit(EVENTS.ITEM_PROCESSED, value);
        } else {
            this.#failed += 1;
            const value: ItemError<T> = { ...itemPayload, err };
            this.#settled.push({ event: 'item_error', value });
            this.#emit(EVENTS.ITEM_ERROR, value);

            if (this.#stopOnError) this.#stop('error');
        }

        this.#wakeIterator();
    }

    #wakeIterator(): void {
        const waiter = this.#iteratorWaiters.shift();
        if (waiter) waiter();
    }

    #wakePump(): void {
        const waiter = this.#pumpWaiters.shift();
        if (waiter) waiter();
    }

    #emit<E extends EventName>(
        event: E,
        payload: EventListenerMap<T, R>[E] extends (p: infer P) => void ? P : never,
    ): void {
        // A throw from a listener is the listener's problem, never the queue's, and never an
        // item failure. Containing it here is what keeps it from surfacing as an uncaught
        // exception and from being counted against the queue.
        try {
            EventEmitter.prototype.emit.call(this, event, payload);
        } catch {
            // contained on purpose
        }
    }

    #summary(): QueueSummary {
        return {
            processed: this.#processed,
            failed: this.#failed,
            cancelled: this.#stopping,
            ...(this.#reason ? { reason: this.#reason } : {}),
        };
    }

    #finish(): void {
        if (this.#finished) return;

        this.#finished = true;

        const summary = this.#summary();

        this.#iteratorDone = true;
        this.#wakeIterator();

        this.#emit(EVENTS.QUEUE_PROCESSED, summary);

        const resolve = this.#resolveStart;
        this.#resolveStart = undefined;
        if (resolve) resolve(summary);
    }
}

export default PromiseQueue;
