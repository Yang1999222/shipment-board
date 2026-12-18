export declare const ENC_SUFFIX: string;
export declare const MIN_PASSWORD: number;
export declare function isEncrypted(data: Buffer): boolean;
export declare function encryptBackup(data: Buffer, password: string): Buffer;
export declare class BackupPasswordError extends Error {
  code: "password_needed" | "wrong_password";
  constructor(code: "password_needed" | "wrong_password", message: string);
}
export declare function decryptBackup(data: Buffer, password: string | null | undefined): Buffer;
export declare function readBackupFile(file: string, password: string | null | undefined): Buffer;
export declare function backupPasswordFrom(env: Record<string, string | undefined>, settingsPath: string | null): string | null;
