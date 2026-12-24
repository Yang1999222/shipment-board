/**
 * 最近删除里看得到、能恢复的：人删的（trash）和合并掉的（merged）。查最近删除都用它，别直接比 state = 'trash'。
 * 合并掉的单独一个状态：退回 v3.6.0 时，旧版只认 trash，恢复它只会恢复一半，还会丢掉撤销合并要用的记录；现在旧版看不到，也清不掉。
 */
import { inArray } from "drizzle-orm";
import { deletedShipments } from "../db/schema.ts";

export const MERGED = "merged";
export const inTrash = inArray(deletedShipments.state, ["trash", MERGED]);
