export class LockQueue {
  private tail: Promise<void> = Promise.resolve();

  runExclusive<T>(task: () => Promise<T>): Promise<T> {
    const resultPromise = this.tail.then(task, task);
    this.tail = resultPromise.then(
      () => undefined,
      () => undefined,
    );
    return resultPromise;
  }
}
