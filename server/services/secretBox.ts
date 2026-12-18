/**
 * v2.27.0 在本机加密保存密钥（邮箱授权码）：AES-256-GCM，钥匙是 data/ 里的 secret.key
 * （32 字节随机数，第一次用时生成，权限 0600；SECRET_KEY_PATH 可以改位置）。
 *
 * 作用是：设置文件被拷走、发给别人、进了备份时，看不到明文。拿到整台电脑（同时拿到
 * secret.key）的人仍然能解开——这只是「不以明文落盘」，不是防本机管理员。
 * 钥匙丢了或换了：解不开就当没存，页面提示重新填。
 */
export { isSealedBox, open, openField, seal, secretKeyPath } from "../../scripts/lib/secretBox.mjs";
export type { SealedBox } from "../../scripts/lib/secretBox.mjs";
