import chai from 'chai';

import PromiseQueue from '../src/promise-queue-manager';

const expect = chai.expect;

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('lazy source', () => {
    it('pulls from a sync iterable, one item at a time', async () => {
        const pulled: number[] = [];
        const source = {
            [Symbol.iterator]: () => {
                let index = 0;
                return {
                    next(): IteratorResult<number> {
                        if (index >= 5) return { done: true, value: undefined };
                        const value = index + 1;
                        pulled.push(value);
                        index += 1;
                        return { done: false, value };
                    },
                };
            },
        };

        const queue = new PromiseQueue<number>({
            concurrence: 2,
            source,
            promise: (item) => wait(1).then(() => item),
        });

        expect(await queue.start()).to.deep.equal({ processed: 5, failed: 0, cancelled: false });
        expect(pulled).to.deep.equal([1, 2, 3, 4, 5]);
    });

    it('pulls from an async iterable and stops pulling once cancelled', async () => {
        const pulled: number[] = [];

        async function* numbers(): AsyncGenerator<number> {
            for (let index = 1; index <= 100; index += 1) {
                pulled.push(index);
                yield index;
                await wait(1);
            }
        }

        const queue = new PromiseQueue<number>({
            concurrence: 1,
            source: numbers(),
            promise: async (item) => {
                if (item === 3) queue.cancel();
                await wait(1);
                return item;
            },
        });

        const summary = await queue.start();

        expect(summary).to.deep.equal({ processed: 3, failed: 0, cancelled: true, reason: 'cancelled' });
        expect(pulled).to.deep.equal([1, 2, 3]);
    });

    it('accepts a plain array and a Set, which are both sync iterables', async () => {
        const fromArray = new PromiseQueue<number>({
            concurrence: 1,
            source: [1, 2, 3],
            promise: (item) => Promise.resolve(item),
        });
        expect(await fromArray.start()).to.deep.equal({ processed: 3, failed: 0, cancelled: false });

        const fromSet = new PromiseQueue<number>({
            concurrence: 1,
            source: new Set([1, 2]),
            promise: (item) => Promise.resolve(item),
        });
        expect(await fromSet.start()).to.deep.equal({ processed: 2, failed: 0, cancelled: false });
    });

    it('reports a throwing source iterator as an error instead of hanging', async () => {
        async function* broken(): AsyncGenerator<number> {
            yield 1;
            throw new Error('source blew up');
            // eslint-disable-next-line no-unreachable
            yield 2;
        }

        const errors: unknown[] = [];
        const queue = new PromiseQueue<number>({
            concurrence: 1,
            source: broken(),
            promise: (item) => Promise.resolve(item),
        });
        queue.on('item_error', (payload) => errors.push(payload.err));

        const summary = await queue.start();

        expect(summary.processed).to.equal(1);
        expect(errors).to.have.lengthOf(1);
        expect((errors[0] as Error).message).to.equal('source blew up');
    });

    it('drains an empty source without failing', async () => {
        const queue = new PromiseQueue<number>({
            concurrence: 2,
            source: [],
            promise: (item) => Promise.resolve(item),
        });

        expect(await queue.start()).to.deep.equal({ processed: 0, failed: 0, cancelled: false });
    });
});
