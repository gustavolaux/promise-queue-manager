import chai from 'chai';

import PromiseQueue from '../src/promise-queue-manager';
import { EVENTS } from '../src/types';

const expect = chai.expect;

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const infiniteSource = async function* (): AsyncGenerator<number> {
    let index = 0;
    for (;;) {
        index += 1;
        yield index;
        await wait(1);
    }
};

describe('cancellation', () => {
    it('cancel() stops scheduling new items and reports the reason', async () => {
        const started: number[] = [];
        const queue = new PromiseQueue<number>({
            concurrence: 1,
            items: [1, 2, 3, 4, 5],
            promise: async (item) => {
                started.push(item);
                if (item === 2) queue.cancel();
                await wait(1);
                return item;
            },
        });

        const summary = await queue.start();

        expect(summary).to.deep.equal({ processed: 2, failed: 0, cancelled: true, reason: 'cancelled' });
        expect(started).to.deep.equal([1, 2]);
    });

    it('an aborted signal stops the queue before it starts', async () => {
        const controller = new AbortController();
        controller.abort();

        const queue = new PromiseQueue<number>({
            concurrence: 1,
            items: [1, 2, 3],
            promise: (item) => Promise.resolve(item),
            signal: controller.signal,
        });

        expect(await queue.start()).to.deep.equal({
            processed: 0, failed: 0, cancelled: true, reason: 'aborted',
        });
    });

    it('a signal aborted mid-flight stops the queue', async () => {
        const controller = new AbortController();
        const processed: number[] = [];
        const queue = new PromiseQueue<number>({
            concurrence: 1,
            items: [1, 2, 3, 4],
            promise: async (item) => {
                await wait(1);
                processed.push(item);
                if (item === 2) controller.abort();
                return item;
            },
            signal: controller.signal,
        });

        const summary = await queue.start();

        expect(summary.cancelled).to.equal(true);
        expect(summary.reason).to.equal('aborted');
        expect(processed).to.deep.equal([1, 2]);
    });

    it('exposes one signal that cancel() aborts', async () => {
        const queue = new PromiseQueue<number>({
            concurrence: 1,
            items: [1, 2],
            promise: (item) => Promise.resolve(item),
        });

        expect(queue.signal.aborted).to.equal(false);
        queue.cancel();
        expect(queue.signal.aborted).to.equal(true);
    });

    it('cancels automatically when the iterator is abandoned', async () => {
        const queue = new PromiseQueue<number>({
            concurrence: 2,
            source: infiniteSource(),
            promise: (item) => wait(1).then(() => item),
        });

        // eslint-disable-next-line no-restricted-syntax
        for await (const event of queue) {
            expect(event.event).to.equal('item_processed');
            break;
        }

        await wait(5);
        expect(queue.signal.aborted).to.equal(true);
    });
});
