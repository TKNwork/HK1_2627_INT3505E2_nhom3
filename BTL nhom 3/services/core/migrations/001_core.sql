CREATE TABLE users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email text NOT NULL UNIQUE,
    display_name text NOT NULL CHECK (length(display_name) > 0),
    password_hash text NOT NULL,
    system_role text NOT NULL DEFAULT 'user' CHECK (system_role IN ('user', 'admin')),
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'locked')),
    created_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz
);

CREATE TABLE sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id),
    refresh_token_hash text NOT NULL UNIQUE,
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz
);
CREATE INDEX sessions_user_id ON sessions(user_id);

CREATE TABLE groups (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL CHECK (length(name) > 0),
    invite_code text NOT NULL UNIQUE,
    last_message_seq bigint NOT NULL DEFAULT 0
);

CREATE TABLE memberships (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    group_id uuid NOT NULL REFERENCES groups(id),
    user_id uuid NOT NULL REFERENCES users(id),
    role text NOT NULL CHECK (role IN ('owner', 'member')),
    joined_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (group_id, user_id)
);
CREATE UNIQUE INDEX one_owner_per_group ON memberships(group_id) WHERE role = 'owner';
CREATE INDEX memberships_user_id ON memberships(user_id);

CREATE TABLE messages (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    group_id uuid NOT NULL REFERENCES groups(id),
    sender_type text NOT NULL DEFAULT 'user' CHECK (sender_type IN ('user', 'ai')),
    sender_id uuid REFERENCES users(id),
    text text NOT NULL CHECK (length(text) > 0),
    reply_to_id uuid,
    seq bigint NOT NULL CHECK (seq > 0),
    sent_at timestamptz NOT NULL DEFAULT now(),
    CHECK (sender_type <> 'user' OR sender_id IS NOT NULL),
    UNIQUE (group_id, seq),
    UNIQUE (group_id, id),
    FOREIGN KEY (group_id, reply_to_id) REFERENCES messages(group_id, id)
);
