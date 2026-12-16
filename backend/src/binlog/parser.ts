/**
 * 棒3 · 日志体系与数据恢复 —— MySQL binlog 行事件解析器
 *
 * 输入是 `mysqlbinlog --base64-output=DECODE-ROWS -v` 的文本输出，解析出结构化的
 * 行级变更（INSERT / UPDATE / DELETE）。Canal 订阅到的 RowChange 在语义上与这里等价，
 * 都是 binlog（ROW 格式 + FULL 行镜像）里的同一份 before/after 镜像：
 *   - 反向 SQL（flashback）靠 before-image 还原被误改/误删的数据；
 *   - 订阅器（binlog-subscribe.ts）靠同一份事件做「变更感知」。
 *
 * 解析规则（与 MySQL 8.0.34 实测输出对齐）：
 *   ### INSERT INTO `db`.`t`
 *   ### SET
 *   ###   @1=1
 *   ###   @2='甲'
 *   ### UPDATE `db`.`t`
 *   ### WHERE
 *   ###   @1=1
 *   ###   @2='旧值'
 *   ### SET
 *   ###   @1=1
 *   ###   @2='新值'
 *   ### DELETE FROM `db`.`t`
 *   ### WHERE
 *   ###   @1=2
 */

export type RowChangeType = 'INSERT' | 'UPDATE' | 'DELETE';

/** binlog 中一列的值：index 是 @N 的 N（从 1 开始，对应表列序号） */
export interface ColumnValue {
  index: number;
  /** mysqlbinlog -v 打印出来的原始字面量（NULL / 数字 / '带转义的字符串' / 0x...） */
  raw: string;
}

export interface RowChange {
  type: RowChangeType;
  schema: string;
  table: string;
  /** UPDATE / DELETE 的变更前镜像（WHERE 段） */
  before?: ColumnValue[];
  /** INSERT / UPDATE 的变更后镜像（SET 段） */
  after?: ColumnValue[];
  /** 事件时间（本地时间字符串 YYYY-MM-DD HH:MM:SS），取自行头 #YYMMDD HH:MM:SS */
  timestamp?: string;
  /** 事件在 binlog 文件中的起始偏移（# at N） */
  position?: number;
  /** binlog 文件名（由调用方按批次回填） */
  binlogFile?: string;
}

/** 解析输出时顺带发现的风险提示（DDL、无法解析的行等） */
export interface ParseWarning {
  code: 'DDL' | 'UNPARSED';
  message: string;
  line?: number;
  timestamp?: string;
  position?: number;
}

export interface ParseResult {
  changes: RowChange[];
  warnings: ParseWarning[];
  /** 输出里出现过的 # at 偏移，便于调用方判断扫描范围 */
  minPosition: number | null;
  maxPosition: number | null;
}

const HEADER_TIME = /^#(\d{2})(\d{2})(\d{2}) (\d{2}):(\d{2}):(\d{2}) server id /;
const AT_POSITION = /^# at (\d+)\s*$/;
const DML_HEAD = /^### (INSERT INTO|UPDATE|DELETE FROM) `([^`]+)`\.`([^`]+)`\s*$/;
const COLUMN_LINE = /^###   @(\d+)=(.*)$/;
const DDL_LINE = /^\s*(DROP|TRUNCATE|ALTER)\s+(TABLE|DATABASE|SCHEMA)\b/i;
const QUERY_HEADER = /\bQuery\b/;

/**
 * 解析 mysqlbinlog 的文本输出。
 * 注意：不对 SQL 语义做任何执行，只做纯文本解析，天然可单测。
 */
export function parseMysqlbinlogOutput(output: string, options: { binlogFile?: string } = {}): ParseResult {
  const lines = output.split(/\r?\n/);
  const changes: RowChange[] = [];
  const warnings: ParseWarning[] = [];
  let minPosition: number | null = null;
  let maxPosition: number | null = null;

  let lastTimestamp: string | undefined;
  let lastPosition: number | undefined;
  let current: RowChange | null = null;
  let section: 'before' | 'after' | null = null;

  const finalize = () => {
    if (!current) return;
    if (current.type === 'INSERT' && !current.after) {
      warnings.push({ code: 'UNPARSED', message: `INSERT ${current.schema}.${current.table} 缺少 SET 段` });
    } else if (current.type === 'DELETE' && !current.before) {
      warnings.push({ code: 'UNPARSED', message: `DELETE ${current.schema}.${current.table} 缺少 WHERE 段` });
    } else if (current.type === 'UPDATE' && (!current.before || !current.after)) {
      warnings.push({ code: 'UNPARSED', message: `UPDATE ${current.schema}.${current.table} 缺少 WHERE 或 SET 段` });
    } else {
      changes.push(current);
    }
    current = null;
    section = null;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    const header = HEADER_TIME.exec(line);
    if (header) {
      const [, yy, mo, dd, hh, mi, ss] = header;
      lastTimestamp = `20${yy}-${mo}-${dd} ${hh}:${mi}:${ss}`;
      continue;
    }

    const at = AT_POSITION.exec(line);
    if (at) {
      finalize();
      lastPosition = Number(at[1]);
      if (minPosition === null || lastPosition < minPosition) minPosition = lastPosition;
      if (maxPosition === null || lastPosition > maxPosition) maxPosition = lastPosition;
      continue;
    }

    const head = DML_HEAD.exec(line);
    if (head) {
      finalize();
      const verb = head[1];
      const type: RowChangeType = verb === 'INSERT INTO' ? 'INSERT' : verb === 'DELETE FROM' ? 'DELETE' : 'UPDATE';
      current = {
        type,
        schema: head[2],
        table: head[3],
        timestamp: lastTimestamp,
        position: lastPosition,
        binlogFile: options.binlogFile,
      };
      section = null;
      continue;
    }

    if (current && line.startsWith('###')) {
      if (line === '### SET') {
        section = 'after';
        continue;
      }
      if (line === '### WHERE') {
        section = 'before';
        continue;
      }
      const col = COLUMN_LINE.exec(line);
      if (col && section) {
        const value: ColumnValue = { index: Number(col[1]), raw: col[2] };
        if (section === 'before') {
          current.before = current.before ?? [];
          current.before.push(value);
        } else {
          current.after = current.after ?? [];
          current.after.push(value);
        }
        continue;
      }
      continue;
    }

    if (line.length > 0 && !line.startsWith('#')) {
      // ### 块结束（比如遇到下一条语句）
      finalize();
    }

    // DDL 探测：mysqlbinlog 把 Query 事件原样打印在 SET ... ; 与 /*!*/; 之间
    if (DDL_LINE.test(line)) {
      warnings.push({
        code: 'DDL',
        message: line.trim().slice(0, 200),
        line: i + 1,
        timestamp: lastTimestamp,
        position: lastPosition,
      });
    } else if (QUERY_HEADER.test(line)) {
      // 只看 Query 事件里的 SQL 文本：向后找第一条不是 SET/COMMENT 的语句行
      for (let j = i + 1; j < Math.min(i + 30, lines.length); j += 1) {
        const candidate = lines[j].trim();
        if (!candidate || candidate.startsWith('SET ') || candidate.startsWith('/*!') || candidate.startsWith('#')) continue;
        if (DDL_LINE.test(candidate)) {
          warnings.push({
            code: 'DDL',
            message: candidate.slice(0, 200),
            line: j + 1,
            timestamp: lastTimestamp,
            position: lastPosition,
          });
        }
        break;
      }
    }
  }
  finalize();

  return { changes, warnings, minPosition, maxPosition };
}

/** 反斜杠转义（mysqlbinlog 的字符串输出格式）还原为原始文本 */
export function unescapeMysqlbinlogString(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch !== '\\' || i === text.length - 1) {
      out += ch;
      continue;
    }
    i += 1;
    const next = text[i];
    switch (next) {
      case '0': out += '\0'; break;
      case 'b': out += '\b'; break;
      case 'n': out += '\n'; break;
      case 'r': out += '\r'; break;
      case 't': out += '\t'; break;
      case 'Z': out += '\x1a'; break;
      case '\\': out += '\\'; break;
      case "'": out += "'"; break;
      case '"': out += '"'; break;
      default: out += next; break;
    }
  }
  return out;
}

/** 把普通字符串转成 MySQL 单引号字面量（用于生成SQL） */
export function sqlStringLiteral(value: string): string {
  let out = '';
  for (const ch of value) {
    switch (ch) {
      case '\\': out += '\\\\'; break;
      case "'": out += "\\'"; break;
      case '\0': out += '\\0'; break;
      case '\n': out += '\\n'; break;
      case '\r': out += '\\r'; break;
      case '\x1a': out += '\\Z'; break;
      default: out += ch;
    }
  }
  return `'${out}'`;
}

/**
 * mysqlbinlog -v 的列值字面量 → 可直接放进 SQL 的字面量。
 * 观察到的形态：NULL、整数/小数、'字符串'（含 \' 转义）、_binary '...'、0x... / X'...'
 * 日期时间也是带引号的 '2026-12-16 10:00:00'，重新转义即可。
 */
export function toSqlLiteral(raw: string): string {
  const trimmed = raw.trim();
  if (/^NULL$/i.test(trimmed)) return 'NULL';
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return trimmed;
  if (/^0x[0-9a-fA-F]*$/.test(trimmed) || /^X'[0-9a-fA-F]*'$/.test(trimmed)) return trimmed;

  // _binary '...' / _utf8mb4'...' 之类带字符集前缀的字面量：保留前缀，重新转义引号内文本
  const prefixed = /^(_binary|_[a-z0-9]+)\s*'([\s\S]*)'$/i.exec(trimmed);
  if (prefixed) {
    const decoded = unescapeMysqlbinlogString(prefixed[2]);
    return `${prefixed[1]} ${sqlStringLiteral(decoded)}`;
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    const decoded = unescapeMysqlbinlogString(trimmed.slice(1, -1));
    return sqlStringLiteral(decoded);
  }
  // 兜底：原样返回（不常见的类型如几何/JSON 的文本形态，mysqlbinlog 已经打印成可执行字面量）
  return trimmed;
}

/** 用于日志展示的脱敏/截断：值不是字符串直接按原文显示 */
export function displayValue(raw: string, maxLength = 80): string {
  if (raw.length <= maxLength) return raw;
  return `${raw.slice(0, maxLength)}…`;
}