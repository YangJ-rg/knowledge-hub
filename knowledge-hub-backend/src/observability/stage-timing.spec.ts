import { measureStage, timedTurn, type StageTiming } from './stage-timing';
it('keeps overlapping request timelines separate, including errors', async () => {
  const timelines: StageTiming[][] = [[], []];
  await Promise.all(
    timelines.map((stages, i) =>
      timedTurn(Date.now(), stages, async () => {
        await Promise.resolve();
        await measureStage('task' + i, async () => i);
        expect(() =>
          measureStage('failed', () => {
            throw Error('failed');
          }),
        ).toThrow();
      }),
    ),
  );
  expect(timelines.map((rows) => rows.map((row) => row.name))).toEqual([
    ['task0', 'failed'],
    ['task1', 'failed'],
  ]);
});
