import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MANAGED_TOPICS,
  RECOMMENDATION_EVENTS_TOPIC,
  SECKILL_DLT_TOPIC,
  SECKILL_RETRY_TOPIC,
  SECKILL_TOPIC,
  TOPIC_MIN_INSYNC_REPLICAS,
  TOPIC_REPLICATION_FACTOR,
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

test('Kafka 受管 topic 使用 4 分区、3 副本，并显式配置 retention', () => {
  for (const topic of MANAGED_TOPICS) {
    assert.equal(topic.numPartitions, 4, `${topic.topic} 分区数`);
    assert.equal(topic.replicationFactor, TOPIC_REPLICATION_FACTOR, `${topic.topic} 副本数`);
    const retention = topic.configEntries?.find((entry) => entry.name === 'retention.ms');
    assert.ok(retention, `${topic.topic} 缺少 retention.ms`);
  }
  const dlt = MANAGED_TOPICS.find((topic) => topic.topic === SECKILL_DLT_TOPIC);
  assert.equal(dlt?.configEntries?.find((entry) => entry.name === 'retention.ms')?.value, '2592000000');
});

test('板块9(1)：集群默认 3 副本 + min.insync.replicas=2，且 min ISR 不超过副本数', () => {
  // 无环境变量时默认集群配置；本机单 broker 可覆盖为 1，此时 min ISR 必须跟着降到 1
  assert.equal(TOPIC_REPLICATION_FACTOR, 3, '默认副本因子');
  assert.equal(TOPIC_MIN_INSYNC_REPLICAS, 2, '默认 min ISR');
  assert.ok(
    TOPIC_MIN_INSYNC_REPLICAS <= TOPIC_REPLICATION_FACTOR,
    'min ISR 不得大于副本因子',
  );
  for (const topic of MANAGED_TOPICS) {
    const minIsr = topic.configEntries?.find((entry) => entry.name === 'min.insync.replicas');
    assert.equal(minIsr?.value, String(TOPIC_MIN_INSYNC_REPLICAS), `${topic.topic} min ISR 配置`);
  }
});
