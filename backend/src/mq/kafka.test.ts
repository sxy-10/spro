import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MANAGED_TOPICS,
  RECOMMENDATION_EVENTS_TOPIC,
  SECKILL_DLT_TOPIC,
  SECKILL_RETRY_TOPIC,
  SECKILL_TOPIC,
} from './kafka.js';

const expectedTopics = [
  SECKILL_TOPIC,
  SECKILL_RETRY_TOPIC,
  SECKILL_DLT_TOPIC,
  RECOMMENDATION_EVENTS_TOPIC,
];

test('Kafka 受管 topic 清单与 compose 初始化脚本一致', () => {
  assert.deepEqual(MANAGED_TOPICS.map((topic) => topic.topic), expectedTopics);
});

test('Kafka 受管 topic 使用 4 分区、1 副本，并显式配置 retention', () => {
  for (const topic of MANAGED_TOPICS) {
    assert.equal(topic.numPartitions, 4, `${topic.topic} 分区数`);
    assert.equal(topic.replicationFactor, 1, `${topic.topic} 副本数`);
    const retention = topic.configEntries?.find((entry) => entry.name === 'retention.ms');
    assert.ok(retention, `${topic.topic} 缺少 retention.ms`);
  }
  const dlt = MANAGED_TOPICS.find((topic) => topic.topic === SECKILL_DLT_TOPIC);
  assert.equal(dlt?.configEntries?.find((entry) => entry.name === 'retention.ms')?.value, '2592000000');
});
