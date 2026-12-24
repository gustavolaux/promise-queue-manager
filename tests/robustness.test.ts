import chai from 'chai';

import PromiseQueue from '../src/promise-queue-manager';

const expect = chai.expect;

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('robustness', () => {
    describe('config validation', () => {
        it('rejects a missing config', () => {
            expect(() => new PromiseQueue(undefined as never)).to.throw('Missing config parameter');
        });

        it('rejects a concurrence below 1', () => {
            expect(() => new PromiseQueue({ concurrence: 0, items: [1], promise: (i) => Promise.resolve(i) }))
                .to.throw('concurrence must be an integer greater than 0');
        });

        it('rejects a non integer concurrence', () => {
            expect(() => new PromiseQueue({ concurrence: 1.5, items: [1], promise: (i) => Promise.resolve(i) }))
                .to.throw('concurrence must be an integer greater than 0');
        });

        it('rejects two work sources at once', () => {
            expect(() => new PromiseQueue({
                concurrence: 1,
                items: [1],
                promises: [() => Promise.resolve(1)],
            })).to.throw('Use only one of items, promises or source');
        });

        it('rejects no work source at all', () => {
            expect(() => new PromiseQueue({ concurrence: 1 })).to.throw('Missing items, promises or source');
        });

        it('rejects a promise function paired with function mode', () => {
            expect(() => new PromiseQueue({
                concurrence: 1,
                promises: [() => Promise.resolve(1)],
                promise: (item: number) => Promise.resolve(item),
            })).to.throw('Use promise with items or source, not with promises');
        });

        it('rejects items without a promise function', () => {
            expect(() => new PromiseQueue({ concurrence: 1, items: [1] })).to.throw('Missing promise');
        });
    });

    describe('concurrency', () => {
        it('never runs more than the configured number at once', async () => {
            let inFlight = 0;
            let peak = 0;

            const queue = new PromiseQueue<number>({
                concurrence: 3,
                items: [1, 2, 3, 4, 5, 6, 7, 8],
                promise: async (item) => {
                    inFlight += 1;
                    peak = Math.max(peak, inFlight);
                    await wait(1);
                    inFlight -= 1;
                    return item;
                },
            });

            expect(await queue.start()).to.deep.equal({ processed: 8, failed: 0, cancelled: false });
            expect(peak).to.equal(3);
        });
    });

    describe('listener isolation', () => {
        it('contains a throwing listener so it is not reported as an item failure', async () => {
            const queue = new PromiseQueue<number>({
                concurrence: 1,
                items: [1, 2],
                promise: (item) => Promise.resolve(item),
            });

            queue.on('item_processed', () => {
                throw new Error('listener blew up');
            });

            expect(await queue.start()).to.deep.equal({ processed: 2, failed: 0, cancelled: false });
        });

        it('does not turn a throwing listener into an item failure', async () => {
            const queue = new PromiseQueue<number>({
                concurrence: 1,
                items: [1, 2],
                promise: (item) => Promise.resolve(item),
            });

            queue.on('item_processed', () => {
                throw new Error('listener blew up');
            });

            // The throw is contained: the queue still drains cleanly and reports no failure.
            expect(await queue.start()).to.deep.equal({ processed: 2, failed: 0, cancelled: false });
        });

        it('stops calling a listener registered with once after one event', async () => {
            const seen: number[] = [];
            const queue = new PromiseQueue<number>({
                concurrence: 1,
                items: [1, 2, 3],
                promise: (item) => Promise.resolve(item),
            });

            queue.once('item_processed', (payload) => seen.push(payload.res));

            await queue.start();

            expect(seen).to.deep.equal([1]);
        });

        it('stops notifying a listener removed with off', async () => {
            const seen: number[] = [];
            const queue = new PromiseQueue<number>({
                concurrence: 1,
                items: [1, 2, 3],
                promise: (item) => Promise.resolve(item),
            });

            const listener = (payload: { res: number }): void => { seen.push(payload.res); };
            queue.on('item_processed', listener);
            queue.off('item_processed', listener);

            await queue.start();

            expect(seen).to.deep.equal([]);
        });
    });

    describe('iterate', () => {
        it('yields results in completion order without an explicit start', async () => {
            const seen: string[] = [];
            const queue = new PromiseQueue<number>({
                concurrence: 3,
                items: [1, 2, 3, 4, 5],
                promise: async (item) => {
                    await wait(item);
                    return item;
                },
            });

            // eslint-disable-next-line no-restricted-syntax
            for await (const event of queue) {
                seen.push(`${event.event}:${(event.value as { res: number }).res}`);
            }

            expect(seen).to.deep.equal([
                'item_processed:1',
                'item_processed:2',
                'item_processed:3',
                'item_processed:4',
                'item_processed:5',
            ]);
        });

        it('yields errors alongside successes', async () => {
            const events: string[] = [];
            const queue = new PromiseQueue<number>({
                concurrence: 1,
                items: [1, 2, 3],
                promise: (item) => (item === 2 ? Promise.reject(new Error('boom')) : Promise.resolve(item)),
            });

            // eslint-disable-next-line no-restricted-syntax
            for await (const event of queue) {
                events.push(event.event);
            }

            expect(events).to.deep.equal(['item_processed', 'item_error', 'item_processed']);
        });

        it('ends the iteration when the queue is cancelled', async () => {
            const seen: number[] = [];
            const queue = new PromiseQueue<number>({
                concurrence: 1,
                source: [1, 2, 3, 4, 5],
                promise: async (item) => {
                    if (item === 2) queue.cancel();
                    await wait(1);
                    return item;
                },
            });

            // eslint-disable-next-line no-restricted-syntax
            for await (const event of queue) {
                seen.push((event.value as { res: number }).res);
            }

            expect(seen).to.deep.equal([1, 2]);
        });
    });
});
