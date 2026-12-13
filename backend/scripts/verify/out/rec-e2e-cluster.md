# S5 · 实时推荐链路实测（Kafka → Flink → Redis → API）

- 时间：2026-12-13T14:31:00.990Z
- 环境：Kafka 172.25.251.151:9092 / Redis 127.0.0.1:6379 / MySQL 127.0.0.1:3307
- 投递埋点：200 条（用户 7），4 批，全部 202
- 画像首次命中：2026-12-13T14:31:00.984Z

## 检查项

| 检查项 | 结果 |
|---|---|
| eventsAccepted | PASS |
| flinkHeartbeatWritten | PASS |
| flinkProcessedAllEvents | PASS |
| profileKeyInRedis | PASS |
| hotKeyInRedis | PASS |
| hotKeyHasTtl | PASS |
| homeSourceIsProfile | PASS |
| homeHasProfileReason | PASS |
| hotRankContinuous | PASS |
| healthOk | PASS |

## Redis 取证

| key | 内容（前 10） |
|---|---|
| rec:profile:7 | 1=79.8, 2=73, 9=52, 8=51, 5=50.2, 11=49, 6=48.8, 12=48.2 |
| rec:hot | 1=79.8, 2=73, 9=52, 8=51, 5=50.2, 11=49, 6=48.8, 12=48.2 |
| rec:job:last_window | 1797172260000 |
| rec:job:events | 200 |
| rec:hot TTL(s) | 3600 |

## 接口返回

```json
{
  "health": {
    "code": 0,
    "message": "ok",
    "data": {
      "ok": true,
      "redis_available": true,
      "last_window_at": "2026-12-13T14:31:00.000Z",
      "last_window_ms": 1797172260000,
      "age_seconds": 1,
      "window_seconds": 20,
      "tolerance_windows": 3,
      "stale": false,
      "events": 200,
      "hot_count": 8,
      "reason": null
    }
  },
  "home": {
    "source": "profile",
    "count": 10,
    "items": [
      {
        "itemId": "1",
        "title": "大理古城深度游",
        "coverUrl": null,
        "score": 79.8,
        "reason": "根据你的浏览与收藏"
      },
      {
        "itemId": "2",
        "title": "丽江古城漫步",
        "coverUrl": null,
        "score": 73,
        "reason": "根据你的浏览与收藏"
      },
      {
        "itemId": "9",
        "title": "普者黑荷花季",
        "coverUrl": null,
        "score": 52,
        "reason": "根据你的浏览与收藏"
      },
      {
        "itemId": "8",
        "title": "元阳梯田摄影",
        "coverUrl": null,
        "score": 51,
        "reason": "根据你的浏览与收藏"
      },
      {
        "itemId": "5",
        "title": "香格里拉藏区秘境",
        "coverUrl": null,
        "score": 50.2,
        "reason": "根据你的浏览与收藏"
      },
      {
        "itemId": "11",
        "title": "建水古城小火车",
        "coverUrl": null,
        "score": 49,
        "reason": "根据你的浏览与收藏"
      }
    ]
  }
}
```

**总判定：PASS**
