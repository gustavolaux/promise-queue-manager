import chai from 'chai';

import PromiseQueue from '../src/promise-queue-manager';
import { EVENTS } from '../src/types';

const expect = chai.expect;

const tick = (ms: number, value: number): Promise<number> => new Promise((resolve) => {
    setTimeout(() => resolve(value), ms);
});

describe('awaitable start()', () => {
    it('resolves with a summary once the queue drains', async () => {
        const queue = new PromiseQueue<number>({
            concurrence: 2,
            items: [1, 2, 3],
            promise: (item) => tick(1, item),
        });

        expect(await queue.start()).to.deep.equal({
            processed: 3, failed: 0, cancelled: false,
        });
    });

    it('never rejects, even when every item fails', async () => {
        const queue = new PromiseQueue<number>({
            concurrence: 2,
            items: [1, 2, 3],
            promise: () => Promise.reject(new Error('nope')),
        });

        // The queue drained on its own, so it is not cancelled and carries no reason.
        expect(await queue.start()).to.deep.equal({
            processed: 0, failed: 3, cancelled: false,
        });
    });

    it('is idempotent: a second start() returns the same promise', async () => {
        const queue = new PromiseQueue<number>({
            concurrence: 1,
            items: [1, 2],
            promise: (item) => tick(1, item),
        });

        const first = queue.start();
        const second = queue.start();

        expect(first).to.equal(second);
        expect(await first).to.deep.equal(await second);
    });

    it('emits queue_processed with the same summary start() resolves with', async () => {
        const queue = new PromiseQueue<number>({
            concurrence: 1,
            items: [1, 2],
            promise: (item) => tick(1, item),
        });

        let seen: unknown;
        queue.on(EVENTS.QUEUE_PROCESSED, (summary) => { seen = summary; });

        const summary = await queue.start();

        expect(seen).to.deep.equal(summary);
    });

    it('resolves in function mode, where no item is attached to the payload', async () => {
        const queue = new PromiseQueue<number, string>({
            concurrence: 2,
            promises: [() => tick(1, 1).then(String), () => tick(1, 2).then(String)],
        });

        const payloads: unknown[] = [];
        queue.on(EVENTS.ITEM_PROCESSED, (payload) => payloads.push(payload));

        expect(await queue.start()).to.deep.equal({
            processed: 2, failed: 0, cancelled: false,
        });
        expect(payloads).to.deep.equal([{ res: '1' }, { res: '2' }]);
    });
});
