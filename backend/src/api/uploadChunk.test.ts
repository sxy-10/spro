/**
 * 棒5 / 板块7 —— 分块上传核心逻辑单元测试（不依赖 DB / 文件系统）
 *
 * 覆盖三项评分点的纯函数：
 *   1. findBadChunk —— 分块校验重传：定位坏片
 *   2. orderedParts + isComplete —— 分片乱序重组、完整性判定
 *   3. canInstantUpload —— 秒传 / 去重判定
 *
 * 运行：cd backend && npx tsx --test src/api/uploadChunk.test.ts
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { sha256, findBadChunk, orderedParts, isComplete, canInstantUpload, sizeMatches } from './uploadChunkRouter.js';

test('板块7(1): findBadChunk 定位校验失败的分片，支持乱序输入', () => {
  // 磁盘上三片的真实 hash（模拟 hashOf 返回）
  const diskHashes: Record<number, string> = {
    0: sha256(Buffer.from('chunk-0')),
    1: sha256(Buffer.from('chunk-1')),
    2: sha256(Buffer.from('chunk-2'))
  };
  // DB 记录里第 1 片的 hash 被篡改（模拟传输损坏）
  const chunks = [
    { part_number: 2, chunk_hash: diskHashes[2] },
    { part_number: 0, chunk_hash: diskHashes[0] },
    { part_number: 1, chunk_hash: 'f'.repeat(64) }
  ];
  assert.equal(findBadChunk(chunks, (part) => diskHashes[part]), 1, '应定位到第 1 片');
  // 全部正常时返回 null
  const good = chunks.map((c, i) => ({ ...c, chunk_hash: diskHashes[[2, 0, 1][i]] }));
  assert.equal(findBadChunk(good, (part) => diskHashes[part]), null);
});

test('板块7(2): orderedParts 乱序输入按 part_number 升序重组', () => {
  assert.deepEqual(
    orderedParts([{ part_number: 3 }, { part_number: 0 }, { part_number: 2 }, { part_number: 1 }]),
    [0, 1, 2, 3]
  );
  // 相同序号（重复上传）不去重由 UPSERT 保证，orderedParts 只负责排序
  assert.deepEqual(orderedParts([{ part_number: 1 }, { part_number: 1 }]), [1, 1]);
});

test('板块7(2): isComplete 片数齐全且序号连续才可合并', () => {
  assert.equal(isComplete([0, 1, 2, 3], 4), true);
  assert.equal(isComplete([0, 2, 3], 4), false, '缺片 1 不可合并');
  assert.equal(isComplete([0, 1, 2], 4), false, '片数不足');
  assert.equal(isComplete([0, 1, 1, 3], 4), false, '序号重复不可合并');
  assert.equal(isComplete([], 0), true);
});

test('板块7(3): canInstantUpload 仅 DONE + hash 一致 + 有附件才秒传', () => {
  const hash = 'a'.repeat(64);
  assert.equal(canInstantUpload({ file_hash: hash, status: 'DONE', attachment_id: 'att-1' }, hash), true);
  assert.equal(canInstantUpload({ file_hash: hash, status: 'UPLOADING', attachment_id: null }, hash), false, '未完成不可秒传');
  assert.equal(canInstantUpload({ file_hash: hash, status: 'DONE', attachment_id: null }, hash), false, '无附件不可秒传');
  assert.equal(canInstantUpload({ file_hash: hash, status: 'DONE', attachment_id: 'att-1' }, 'b'.repeat(64)), false, 'hash 不符不可秒传');
  assert.equal(canInstantUpload(undefined, hash), false, '无会话不可秒传');
});

test('板块7(1): sha256 稳定且区分内容', () => {
  assert.equal(sha256(Buffer.from('abc')), sha256(Buffer.from('abc')));
  assert.notEqual(sha256(Buffer.from('abc')), sha256(Buffer.from('abd')));
  assert.match(sha256(Buffer.from('x')), /^[0-9a-f]{64}$/);
});

test('板块7(2): sizeMatches 归一化 BIGINT 字符串，防止大小校验误报（真机回归）', () => {
  // pool 配 bigNumberStrings:true，BIGINT UNSIGNED 以字符串返回
  assert.equal(sizeMatches(1048576, '1048576'), true, '字符串尺寸应判等');
  assert.equal(sizeMatches(1048576, 1048576), true, '数字尺寸应判等');
  assert.equal(sizeMatches(1048576, '1048577'), false, '尺寸不符应拒绝');
  assert.equal(sizeMatches(0, '0'), true);
});
