/**
 * 整张表取几列，让数据库拼成一段 JSON 再一次解析：PGlite 一行一行往外搬很慢，5500 行 210 ms，拼成 JSON 36 ms。
 * 取出来的值和 drizzle 的 select 一样：numeric 是文字，时间是 Date（到毫秒），json 列是解析好的。
 */
import { is, sql, type SQL } from "drizzle-orm";
import { PgColumn, PgNumeric, type PgTable } from "drizzle-orm/pg-core";
import type { AppDb } from "./client.ts";

type Cols = Record<string, PgColumn | SQL>;
type Value<C> = C extends SQL<infer T> ? T : C extends PgColumn<infer B> ? (B["notNull"] extends true ? B["data"] : B["data"] | null) : never;
export type JsonRow<S extends Cols> = { [K in keyof S]: Value<S[K]> };

export async function jsonRows<S extends Cols>(db: AppDb, from: PgTable, cols: S, opts: { where?: SQL; orderBy?: SQL } = {}): Promise<JsonRow<S>[]> {
  const keys = Object.keys(cols);
  const parts = keys.map((k) => (is(cols[k], PgNumeric) ? sql`${cols[k]}::text` : sql`${cols[k]}`));
  const res = await db.execute(sql`SELECT json_agg(json_build_array(${sql.join(parts, sql`, `)})${opts.orderBy ? sql` ORDER BY ${opts.orderBy}` : sql``})::text AS j FROM ${from}${opts.where ? sql` WHERE ${opts.where}` : sql``}`);
  const text = (res as unknown as { rows: { j: string | null }[] }).rows[0]!.j;
  const dates = keys.map((k) => is(cols[k], PgColumn) && cols[k].dataType === "date");
  return (text ? (JSON.parse(text) as unknown[][]) : []).map((r) => {
    const row: Record<string, unknown> = {};
    for (let i = 0; i < keys.length; i++) row[keys[i]!] = dates[i] && r[i] != null ? new Date(r[i] as string) : r[i];
    return row as JsonRow<S>;
  });
}
