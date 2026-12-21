import { expect, it } from 'vitest';
import { imStore } from '../src/lib/imStore';

it('客服断线补收游标不会越过缺失的消息', () => {
  const convId = 'cursor-regression';
  const receive = (seq: number) => imStore.mergeIncomingMessage({
    convId, seq, clientMsgId: `message-${seq}`, senderId: '1', content: '咨询消息'
  });
  receive(1);
  receive(3);
  expect(imStore.getLastSeq(convId)).toBe(1);
  receive(2);
  expect(imStore.getLastSeq(convId)).toBe(3);
});
