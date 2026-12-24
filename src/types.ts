export const EVENTS = Object.freeze({
    ITEM_ERROR: 'item_error',
    ITEM_PROCESSED: 'item_processed',
    ITEM_PROCESSING: 'item_processing',
    QUEUE_PROCESSED: 'queue_processed',
} as const);

export type EventName = typeof EVENTS[keyof typeof EVENTS];

/** Item mode: the queue hands your function one item and expects the result back. */
export type PromiseFunction<T, R = T> = (item: T) => Promise<R>;

/** Function mode: the queue calls it with no arguments. */
export type ThunkFunction<R> = () => Promise<R>;

export interface ItemProcessing<T> {
    item?: T;
}

export interface ItemProcessed<T, R = T> {
    item?: T;
    res: R;
}

export interface ItemError<T> {
    item?: T;
    err: unknown;
}

/** Emitted by the async iterator, in the order results land. */
export type ItemEvent<T, R = T> =
    | { event: 'item_processed'; value: ItemProcessed<T, R> }
    | { event: 'item_error'; value: ItemError<T> };

/** Terminal signal. `start()` resolves with it and `queue_processed` carries it. */
export interface QueueSummary {
    processed: number;
    failed: number;
    cancelled: boolean;
    reason?: 'cancelled' | 'error' | 'aborted';
}

/** Anything the queue can pull work from. One of these per queue, never more. */
export type QueueSource<T> = Iterable<T> | AsyncIterable<T>;

/** Listener signature per event name. Declared last so every payload type above is defined. */
export type EventListenerMap<T, R> = {
    item_error: (payload: ItemError<T>) => void;
    item_processed: (payload: ItemProcessed<T, R>) => void;
    item_processing: (payload: ItemProcessing<T>) => void;
    queue_processed: (summary: QueueSummary) => void;
};

export interface Config<T, R = T> {
    concurrence: number;
    shouldStopOnError?: boolean;
    /** Item mode: paired with `promise`. */
    items?: Array<T>;
    /** Item mode: receives each item. */
    promise?: PromiseFunction<T, R>;
    /** Function mode: each entry is called with no arguments. */
    promises?: Array<ThunkFunction<R>>;
    /** Lazy mode: pulled one at a time, sync or async iterable. */
    source?: QueueSource<T>;
    /** Standard cancellation. `cancel()` is the equivalent imperative call. */
    signal?: AbortSignal;
}
