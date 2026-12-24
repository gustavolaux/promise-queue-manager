import chai from 'chai';

import PromiseQueue from '../src/promise-queue-manager';
import { EVENTS } from '../src/types';
import type { Config, ItemError, ItemProcessed, ItemProcessing, QueueSummary } from '../src/types';

const expect = chai.expect;

/**
 * These assertions are compile time: if the event payloads or the config shape drift, this
 * file stops typechecking. The runtime checks only guard against the file being silently
 * skipped by mocha.
 */
describe('event and config typing', () => {
    it('types each event payload', async () => {
        interface Config<T, R = T> {
            concurrence: number;
            items?: Array<T>;
            promise?: (item: T) => Promise<R>;
        }

        const config: Config<number, string> = {
            concurrence: 2,
            items: [1, 2],
            promise: (item) => Promise.resolve(String(item)),
        };

        const queue = new PromiseQueue<number, string>(config);

        const processing: ItemProcessing<number>[] = [];
        const processed: ItemProcessed<number, string>[] = [];
        const errors: ItemError<number>[] = [];
        let summary: QueueSummary | undefined;

        queue.on(EVENTS.ITEM_PROCESSING, (payload: ItemProcessing<number>) => processing.push(payload));
        queue.on(EVENTS.ITEM_PROCESSED, (payload: ItemProcessed<number, string>) => processed.push(payload));
        queue.on(EVENTS.ITEM_ERROR, (payload: ItemError<number>) => errors.push(payload));
        queue.on(EVENTS.QUEUE_PROCESSED, (value: QueueSummary) => { summary = value; });

        expect(await queue.start()).to.deep.equal({ processed: 2, failed: 0, cancelled: false });
        expect(summary).to.deep.equal({ processed: 2, failed: 0, cancelled: false });
        expect(processing).to.deep.equal([{ item: 1 }, { item: 2 }]);
        expect(processed).to.deep.equal([{ item: 1, res: '1' }, { item: 2, res: '2' }]);
        expect(errors).to.deep.equal([]);
    });

    it('keeps the error payload unknown, as it must be', () => {
        const queue = new PromiseQueue<number>({
            concurrence: 1,
            items: [1],
            promise: () => Promise.reject(new Error('boom')),
        });

        queue.on(EVENTS.ITEM_ERROR, (payload) => {
            // `payload.err` is `unknown`, so narrowing is required before use.
            const err: unknown = payload.err;
            expect(err).to.be.instanceOf(Error);
        });
    });

    it('accepts the EVENTS constants as event names', () => {
        expect(Object.isFrozen(EVENTS)).to.equal(true);
        expect(EVENTS.ITEM_PROCESSED).to.equal('item_processed');
        expect(EVENTS.ITEM_PROCESSING).to.equal('item_processing');
        expect(EVENTS.ITEM_ERROR).to.equal('item_error');
        expect(EVENTS.QUEUE_PROCESSED).to.equal('queue_processed');
    });

    it('exposes the same EVENTS table on the class', () => {
        expect(PromiseQueue.EVENTS).to.equal(EVENTS);
    });
});
