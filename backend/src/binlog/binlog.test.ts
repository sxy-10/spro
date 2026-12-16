import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMysqlbinlogOutput, toSqlLiteral, unescapeMysqlbinlogString } from './parser.js';
import { buildFlashbackStatements, type TableMeta } from './flashback.js';

const SAMPLE = `# at 1146
#261216 15:28:00 server id 1  end_log_pos 1243 CRC32 0xc4ad176c \tWrite_rows: table id 89 flags: STMT_END_F
### INSERT INTO \`binlog_probe\`.\`t_demo\`
### SET
###   @1=1
###   @2='甲'
###   @3=12.50
###   @4=NULL
###   @5='2026-12-16 10:00:00'
###   @6='it\\'s ok'
# at 1511
#261216 15:28:00 server id 1  end_log_pos 1604 CRC32 0xaf356184 \tUpdate_rows: table id 89 flags: STMT_END_F
### UPDATE \`binlog_probe\`.\`t_demo\`
### WHERE
###   @1=1
###   @2='甲'
###   @3=12.50
###   @4=NULL
###   @5='2026-12-16 10:00:00'
###   @6='hello'
### SET
###   @1=1
###   @2='甲'
###   @3=88.80
###   @4='改'
###   @5='2026-12-16 10:00:00'
###   @6='hello'
# at 1863
#261216 15:28:00 server id 1  end_log_pos 1960 CRC32 0xaaaa \tDelete_rows: table id 89 flags: STMT_END_F
### DELETE FROM \`binlog_probe\`.\`t_demo\`
### WHERE
###   @1=2
###   @2='乙'
###   @3=99.90
###   @4=NULL
###   @5='2026-12-16 10:01:00'
###   @6='it\\'s ok'
# at 2000
`;

const META: TableMeta = {
  schema: 'binlog_probe',
  table: 't_demo',
  columns: [
    { ordinal: 1, name: 'id', isPrimaryKey: true },
    { ordinal: 2, name: 'name', isPrimaryKey: false },
    { ordinal: 3, name: 'amount', isPrimaryKey: false },
    { ordinal: 4, name: 'note', isPrimaryKey: false },
    { ordinal: 5, name: 'created_at', isPrimaryKey: false },
    { ordinal: 6, name: 'payload', isPrimaryKey: false },
  ],
};

test('解析 mysqlbinlog 输出：INSERT / UPDATE / DELETE 与转义字符串', () => {
  const parsed = parseMysqlbinlogOutput(SAMPLE, { binlogFile: 'test-bin.000001' });
  assert.equal(parsed.changes.length, 3);
  assert.equal(parsed.changes[0].type, 'INSERT');
  assert.equal(parsed.changes[0].schema, 'binlog_probe');
  assert.equal(parsed.changes[0].table, 't_demo');
  assert.equal(parsed.changes[0].after?.length, 6);
  assert.equal(unescapeMysqlbinlogString("it\\'s ok"), "it's ok");
  assert.equal(parsed.changes[1].type, 'UPDATE');
  assert.equal(parsed.changes[1].before?.[2].raw, '12.50');
  assert.equal(parsed.changes[1].after?.[3].raw, "'改'");
  assert.equal(parsed.changes[2].type, 'DELETE');
  assert.equal(parsed.changes[2].before?.[0].raw, '2');
  assert.equal(parsed.minPosition, 1146);
  assert.equal(parsed.maxPosition, 2000);
});

test('生成反向 SQL：倒序、按主键定位、字符串与 NULL 原样还原', () => {
  const parsed = parseMysqlbinlogOutput(SAMPLE);
  const meta = new Map<string, TableMeta>([['binlog_probe.t_demo', META]]);
  const result = buildFlashbackStatements(parsed.changes, meta);
  assert.equal(result.statements.length, 3);

  // 倒序：先撤销最后一条 DELETE → 原样 INSERT 回去
  assert.equal(result.statements[0].sourceType, 'DELETE');
  assert.ok(result.statements[0].sql.startsWith('INSERT INTO `binlog_probe`.`t_demo`'));
  assert.ok(result.statements[0].sql.includes("(2, '乙', 99.90, NULL, '2026-12-16 10:01:00', 'it\\'s ok')"));

  // 再撤销 UPDATE → 改回 before 镜像
  assert.equal(result.statements[1].sourceType, 'UPDATE');
  assert.equal(
    result.statements[1].sql,
    "UPDATE `binlog_probe`.`t_demo` SET `id` = 1, `name` = '甲', `amount` = 12.50, `note` = NULL, `created_at` = '2026-12-16 10:00:00', `payload` = 'hello' WHERE `id` = 1 LIMIT 1"
  );

  // 最后撤销 INSERT → 按主键删除
  assert.equal(result.statements[2].sourceType, 'INSERT');
  assert.equal(result.statements[2].sql, 'DELETE FROM `binlog_probe`.`t_demo` WHERE `id` = 1 LIMIT 1');
  assert.deepEqual(result.summary, {
    insertEvents: 1, updateEvents: 1, deleteEvents: 1, statements: 3, skippedTables: [],
  });
});

test('列值字面量转换：数字 / 字符串 / _binary / 十六进制', () => {
  assert.equal(toSqlLiteral('NULL'), 'NULL');
  assert.equal(toSqlLiteral('12.50'), '12.50');
  assert.equal(toSqlLiteral("'it\\'s ok'"), "'it\\'s ok'");
  assert.equal(toSqlLiteral("_binary 'abc'"), "_binary 'abc'");
  assert.equal(toSqlLiteral("0x4142"), '0x4142');
});

test('无主键表用全部列 <=> 定位', () => {
  const parsed = parseMysqlbinlogOutput(SAMPLE);
  const noPk: TableMeta = {
    schema: 'binlog_probe',
    table: 't_demo',
    columns: META.columns.map((column) => ({ ...column, isPrimaryKey: false })),
  };
  const result = buildFlashbackStatements(parsed.changes, new Map([['binlog_probe.t_demo', noPk]]));
  assert.ok(result.statements[2].sql.includes('`id` <=> 1 AND `name` <=> \'甲\''));
});