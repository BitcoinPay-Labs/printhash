/* SPEC §1.1 作った鍵の控え。確かめたと明示し、控えを取ってからでないと先へ進ませない */

export interface BackupState {
    /* テキストファイルを保存した（ダウンロード、共有、新しいタブのどれか） */
    readonly saved: boolean
    /* 保存を試し、どの方法も使えなかった */
    readonly saveFailed: boolean
    readonly copied: boolean
    /* 非同期のクリップボードが使える */
    readonly clipboard: boolean
    readonly confirmed: boolean
}

/*
 * コピーとファイルの両方。クリップボードが無ければファイル（と選べる文字）だけ、ファイルを保存できなければコピーだけで足りる
 */
export function backupComplete(s: BackupState): boolean {
    if (!s.confirmed) return false
    if (s.saved) return s.copied || !s.clipboard
    return s.saveFailed && s.copied
}
