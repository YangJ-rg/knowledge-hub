import { ChatService } from './chat.service';

function setup() {
  const em = {
    findOne: jest.fn().mockResolvedValue({ userId: 'owner' }),
    find: jest.fn(),
  };
  const unused = {} as never;
  const service = new ChatService(em as never, unused, unused, unused, unused);
  return { em, service };
}

it('returns a chronological cursor page and preserves the original list API', async () => {
  const { service, em } = setup();
  em.find.mockResolvedValueOnce([{ sequenceNo: 4 }, { sequenceNo: 3 }]);
  expect(await service.listMessages('1', 'owner', '2', '5')).toEqual([
    { sequenceNo: 3 },
    { sequenceNo: 4 },
  ]);
  expect(em.find.mock.calls[0][1]).toMatchObject({
    take: 2,
    where: { sessionId: '1', sequenceNo: { _value: 5 } },
  });
  await service.listMessages('1', 'owner');
  expect(em.find.mock.calls[1][1]).toEqual({
    where: { sessionId: '1' },
    order: { sequenceNo: 'ASC' },
  });
  await expect(
    service.listMessages('1', 'owner', '1000'),
  ).rejects.toMatchObject({ status: 400 });
});

it('checks ownership before reading a turn and scopes the answer to the session', async () => {
  const { service, em } = setup();
  await expect(service.turn('1', 'qid', 'other')).rejects.toMatchObject({
    status: 404,
  });
  expect(em.findOne).toHaveBeenCalledTimes(1);
  em.findOne
    .mockResolvedValueOnce({ userId: 'owner' })
    .mockResolvedValueOnce({ turnId: 'turn' })
    .mockResolvedValueOnce(null);
  expect(await service.turn('1', 'qid', 'owner')).toEqual({ answer: null });
  expect(em.findOne.mock.calls[3][1].where).toEqual({
    sessionId: '1',
    turnId: 'turn',
    role: 'assistant',
  });
});
