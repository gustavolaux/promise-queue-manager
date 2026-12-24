# promise-queue-manager

[![npm version](https://img.shields.io/npm/v/promise-queue-manager.svg?style=flat)](https://www.npmjs.org/package/promise-queue-manager)
[![install size](https://packagephobia.now.sh/badge?p=promise-queue-manager)](https://packagephobia.now.sh/result?p=promise-queue-manager)
[![language](https://img.shields.io/github/languages/top/gustavolaux/promise-queue-manager?style=flat)](https://www.npmjs.org/package/promise-queue-manager)
[![npm](https://img.shields.io/npm/dm/promise-queue-manager?style=flat)](https://www.npmjs.org/package/promise-queue-manager)

A queue manager for concurrent promise execution

## Installation

```sh
npm i -S promise-queue-manager
```

## Why use this module?

Sometimes you have to do any large processing using a promise list and you don't want to `Promise.all` then because it will load all the promises into memory and will stop when any error occur. This package can help you with that! You can specify concurrence and set if it can continue processing even if any error occur. It has zero external dependencies and uses `EventEmitter` to control event flow.

## Upgrading

### From 3.x.x to 4.x.x

Runs on Node 18 or newer. Tested on 18, 20, 22, 24 and 26; Node 18 and 20 are end-of-life upstream.

- `start()` now returns a promise that resolves with a `QueueSummary` (`processed`, `failed`, `cancelled` and, when the queue stopped early, `reason`). It never rejects, and calling it twice returns the same promise.
- `err` on `item_error` is `unknown`, so narrow it before use.
- Three ways to feed the queue, exactly one per queue: `items` plus `promise` (item mode), `promises` (function mode) or `source` (lazy mode, any sync or async iterable, pulled one at a time).
- `cancel()` and the new `signal` config option are the same cancellation path: `cancel()` aborts the queue's own `AbortSignal`, exposed as `queue.signal`.
- `iterate()` (or `for await ... of queue`) yields results in completion order and starts the queue for you. Breaking out of the loop cancels the queue.
- A throw inside a listener is contained: it is never reported as an item failure.

### From 2.x.x to 3.x.x

- Old constructor parameters `concurrence` and `shouldStopOnError` are now passed in `config` object.
- The `promises` list parameter now require a function that returns a promise to avoid early promise execution. (Huge thanks to [@dArignac](https://github.com/dArignac) with [this issue](https://github.com/gustavolaux/promise-queue-manager/issues/16))

### From 1.x.x to 2.x.x

- `PromiseQueue.EVENTS.QUEUE_PROCESSED` is now fired even if `shouldStopOnError` is set to `true`.

## Usage

### Demo

You can access a repl demo [here](https://repl.it/@gustavolaux/promise-queue-manager-demo)

### Setup

You can use this lib in three ways: with a list of functions that return a promise, with a promise and a list of items to process, or with a lazy source of items. In all three cases:

```ts
const saveOnDatabase = async (data) => {
    const result = await repository.save(data);

    return result;
};

const config = {
    concurrence: 10,
    shouldStopOnError: true,
};
```

Using a list of promises:
```ts
const items = [
    { name: 'foo' },
    { name: 'bar' },
];

// you need to wrap your promise inside a function
// to avoid early calls
config.promises = items.map(item => () => saveOnDatabase(item));
```

Using a list of items:
```ts
const items = [
    { name: 'foo' },
    { name: 'bar' },
];

config.promise = saveOnDatabase;
config.items = items;
```

Using a lazy source, pulled one item at a time so a large or infinite stream never sits in memory:
```ts
async function* rows() {
    for await (const row of repository.cursor()) yield row;
}

config.promise = saveOnDatabase;
config.source = rows();
```

Now you can initialize the queue:
```ts
const queue = new PromiseQueue<YourInterface>(config);
```

### Listening

Now you can setup your listeners. The `PromiseQueue` class have a static enum that helps you setting up your listeners: `ITEM_ERROR`, `ITEM_PROCESSING`, `ITEM_PROCESSED` and `QUEUE_PROCESSED`, it stays in `PromiseQueue.EVENTS`.
```ts
queue.on(PromiseQueue.EVENTS.ITEM_ERROR, (response: ItemError<any>) => {
    console.error(response);

    // you can manually stop the queue calling `.cancel` method
    queue.cancel();
});

// useful only if `items` is used
queue.on(PromiseQueue.EVENTS.ITEM_PROCESSING, (response: ItemProcessing<any>) => {
    console.log(response);
});

queue.on(PromiseQueue.EVENTS.ITEM_PROCESSED, (response: ItemProcessed<any>) => {
    console.log(response);

    // you can set some rule to cancel the queue anytime you want
    const canContinue = someMethod();
    if (!canContinue) queue.cancel();
});

queue.on(PromiseQueue.EVENTS.QUEUE_PROCESSED, () => {
    console.log(`Done!`);
});
```

Now you can start the queue:
```ts
const summary = await queue.start();
console.log(summary); // { processed: 2, failed: 0, cancelled: false }
```

Or consume the results as they land, which also starts the queue:
```ts
for await (const { event, value } of queue) {
    console.log(event, value);
}
```

To stop the queue from anywhere, including outside the library, cancel it or pass an `AbortSignal`:
```ts
queue.cancel();

const controller = new AbortController();
new PromiseQueue(config).signal; // the signal this queue watches
new PromiseQueue({ ...config, signal: controller.signal }); // or bring your own
```

## License

promise-queue-manager is freely distributable under the terms of the [MIT license](https://github.com/gustavolaux/promise-queue-manager/blob/master/LICENSE).
