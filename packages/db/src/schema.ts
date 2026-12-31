// Durable Object の SQLite のスキーマ。1 文ずつ実行する（ctx.storage.sql は束縛付きの複文を受け付けない）

export const SCHEMA_VERSION = 1

export const SCHEMA: readonly string[] = [
    `CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
    )`,
    // SPEC §7.2.1 (1) のジャーナル。seq は最初に記録した順（JSONL の行順に当たる）
    `CREATE TABLE IF NOT EXISTS journal (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        txid TEXT NOT NULL UNIQUE,
        raw BLOB NOT NULL,
        state TEXT NOT NULL,
        record TEXT NOT NULL
    )`,
    // 予約。クライアントの識別子（IP の HMAC）は書かない
    `CREATE TABLE IF NOT EXISTS reservation (
        id TEXT PRIMARY KEY,
        txid TEXT NOT NULL,
        vout INTEGER NOT NULL,
        sats INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
    )`,
    // FAILED になった Tx の予約入力。WoC が未使用と答えたらプールに戻す
    `CREATE TABLE IF NOT EXISTS pending_release (
        outpoint TEXT PRIMARY KEY,
        src_txid TEXT NOT NULL,
        vout INTEGER NOT NULL,
        sats INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0
    )`,
    // FAILED になった txid。圧縮でジャーナルから消えても、その出力をプールに入れないため
    `CREATE TABLE IF NOT EXISTS dead_tx (
        txid TEXT PRIMARY KEY
    )`,
    // 検証済みの生 Tx（無期限）。古い順に捨てる
    `CREATE TABLE IF NOT EXISTS raw_cache (
        txid TEXT PRIMARY KEY,
        raw BLOB NOT NULL,
        bytes INTEGER NOT NULL,
        seq INTEGER NOT NULL
    )`,
    "CREATE INDEX IF NOT EXISTS raw_cache_seq ON raw_cache (seq)",
    // モックのチェーン（SPEC §7.4）
    `CREATE TABLE IF NOT EXISTS mock_block (
        height INTEGER PRIMARY KEY,
        hash TEXT NOT NULL UNIQUE,
        header BLOB NOT NULL,
        merkle TEXT NOT NULL,
        time INTEGER NOT NULL,
        nonce INTEGER NOT NULL,
        txids TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS mock_tx (
        txid TEXT PRIMARY KEY,
        raw BLOB NOT NULL,
        height INTEGER NOT NULL,
        idx INTEGER NOT NULL,
        seq INTEGER NOT NULL
    )`,
    "CREATE INDEX IF NOT EXISTS mock_tx_height ON mock_tx (height, seq)",
    `CREATE TABLE IF NOT EXISTS mock_out (
        txid TEXT NOT NULL,
        vout INTEGER NOT NULL,
        script TEXT NOT NULL,
        sats INTEGER NOT NULL,
        PRIMARY KEY (txid, vout)
    )`,
    "CREATE INDEX IF NOT EXISTS mock_out_script ON mock_out (script)",
    `CREATE TABLE IF NOT EXISTS mock_spent (
        outpoint TEXT PRIMARY KEY,
        spender TEXT NOT NULL,
        vin INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS mock_flag (
        kind TEXT NOT NULL,
        txid TEXT NOT NULL,
        PRIMARY KEY (kind, txid)
    )`,
    // 暗号化済みのパスキーとアカウントの紐づけ。サーバーは平文の秘密鍵を見ない
    `CREATE TABLE IF NOT EXISTS passkey_link (
        prf_hash TEXT NOT NULL,
        pub_hex TEXT NOT NULL,
        cred_id TEXT NOT NULL,
        label TEXT NOT NULL,
        wrapped_priv TEXT NOT NULL,
        iv TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (prf_hash, pub_hex)
    )`,
    "CREATE INDEX IF NOT EXISTS passkey_link_pub ON passkey_link (pub_hex)",
    // 暗号化済みのアカウント情報（名前・メールアドレス）
    `CREATE TABLE IF NOT EXISTS account_profile (
        pub_hex TEXT PRIMARY KEY,
        enc_profile TEXT NOT NULL,
        iv TEXT NOT NULL,
        updated_at INTEGER NOT NULL
    )`,
    // 暗号化済みの登録契約先リスト（サーバーは平文を見ない）
    `CREATE TABLE IF NOT EXISTS account_contacts (
        pub_hex TEXT PRIMARY KEY,
        enc_contacts TEXT NOT NULL,
        iv TEXT NOT NULL,
        updated_at INTEGER NOT NULL
    )`,
    // MCP サーバー接続用の API キー（生キーは保存せず SHA-256 ハッシュのみ保持）
    `CREATE TABLE IF NOT EXISTS mcp_api_key (
        key_hash TEXT PRIMARY KEY,
        key_prefix TEXT NOT NULL,
        pub_hex TEXT NOT NULL,
        label TEXT NOT NULL,
        scope TEXT NOT NULL,
        agent_wif TEXT,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER
    )`,
    "CREATE INDEX IF NOT EXISTS mcp_api_key_pub ON mcp_api_key (pub_hex)",
]
