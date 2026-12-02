/**
 * 旧系统（Windows 7 / 8 / 8.1 32 位）的 SQLite 后端。
 *
 * Electron 22 是最后一个支持 Windows 7/8 的版本，它内置 Node.js 16，没有 `node:sqlite`。
 * 这里用 node-sqlite3-wasm（SQLite 的 WebAssembly 构建，带真实文件系统访问）提供与
 * `node:sqlite` 相同的同步 API，业务层仍然只调用 driver / repository，不感知后端差异。
 *
 * 注意：
 * - 所有语句在 VACUUM INTO 和 close 前统一 finalize，否则 SQLite 会报
 *   “cannot VACUUM - SQL statements in progress”。
 * - 该模块只在 `node:sqlite` 不可用时才会被 require，现代系统仍然走原生实现。
 */
export interface SqliteRunResult {
  changes: number | bigint;
  lastInsertRowid?: number | bigint;
}

export interface SqliteStatement {
  run(...params: unknown[]): SqliteRunResult;
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Record<string, unknown>[];
}

export interface SqliteConnection {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

interface LegacyStatement {
  run(values?: unknown[]): { changes: number; lastInsertRowid: number | bigint };
  get(values?: unknown[]): Record<string, unknown> | null;
  all(values?: unknown[]): Record<string, unknown>[];
  finalize(): void;
  readonly isFinalized: boolean;
}

interface LegacyDatabaseHandle {
  exec(sql: string): void;
  prepare(sql: string): LegacyStatement;
  close(): void;
}

interface LegacyModule {
  Database: new (file: string, options?: { readOnly?: boolean; fileMustExist?: boolean }) => LegacyDatabaseHandle;
}

declare const require: (id: string) => unknown;

function loadLegacyModule(): LegacyModule {
  try {
    return require('node-sqlite3-wasm') as LegacyModule;
  } catch (error) {
    throw new Error(
      `当前系统没有可用的 SQLite 运行时：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** 与 node:sqlite 的 DatabaseSync 保持同样的同步调用习惯。 */
export class WasmDatabase implements SqliteConnection {
  private readonly inner: LegacyDatabaseHandle;
  private readonly statements = new Set<LegacyStatement>();

  constructor(file: string, options: { readOnly?: boolean } = {}) {
    const mod = loadLegacyModule();
    this.inner = new mod.Database(file, options);
  }

  exec(sql: string): void {
    // VACUUM 要求没有未完成的语句；业务层创建的语句只在当前事务内使用，可以安全收口。
    if (/^\s*VACUUM\s+INTO/i.test(sql)) this.finalizeStatements();
    this.inner.exec(sql);
  }

  prepare(sql: string): SqliteStatement {
    const statement = this.inner.prepare(sql) as LegacyStatement;
    this.statements.add(statement);
    return {
      run: (...params: unknown[]): SqliteRunResult => {
        const result = statement.run(params);
        return { changes: result.changes, lastInsertRowid: result.lastInsertRowid };
      },
      get: (...params: unknown[]): Record<string, unknown> | undefined =>
        statement.get(params) ?? undefined,
      all: (...params: unknown[]): Record<string, unknown>[] => statement.all(params),
    };
  }

  close(): void {
    this.finalizeStatements();
    this.inner.close();
  }

  private finalizeStatements(): void {
    for (const statement of this.statements) {
      try {
        if (!statement.isFinalized) statement.finalize();
      } catch {
        // 已经结束的语句忽略
      }
    }
    this.statements.clear();
  }
}

export function createLegacyDatabase(file: string, options: { readOnly?: boolean } = {}): SqliteConnection {
  return new WasmDatabase(file, options);
}

/** 探测旧后端是否可用（wasm 文件缺失时给出明确原因）。 */
export function legacyDatabaseAvailable(): boolean {
  try {
    loadLegacyModule();
    return true;
  } catch {
    return false;
  }
}
