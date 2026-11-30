CREATE TABLE telegram_links (
    user_id uuid PRIMARY KEY,
    code_hash text NOT NULL UNIQUE,
    code_expires_at timestamptz NOT NULL,
    telegram_chat_id bigint UNIQUE CHECK (telegram_chat_id > 0),
    linked_at timestamptz,
    CHECK ((telegram_chat_id IS NULL) = (linked_at IS NULL))
);
