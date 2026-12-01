-- Šema za PostgreSQL (Neon). Nalepi ceo fajl u Neon "SQL Editor" i pokreni.

CREATE TABLE games (
    bgg_id            INTEGER       PRIMARY KEY,           -- ID iz BGG linka
    name              VARCHAR(200)  NOT NULL,
    weight            NUMERIC(3,2)  CHECK (weight BETWEEN 1 AND 5),
    min_players       INTEGER       CHECK (min_players >= 1),
    max_players       INTEGER       CHECK (max_players >= 1),
    best_players_bgg  VARCHAR(20),
    best_players_mine VARCHAR(20),
    expansion_count   INTEGER       NOT NULL DEFAULT 0 CHECK (expansion_count >= 0),  -- održava okidač
    my_rating         NUMERIC(3,1)  CHECK (my_rating BETWEEN 1 AND 10),
    image_url         VARCHAR(500),
    owner             VARCHAR(10)   NOT NULL DEFAULT 'MINE',
    created_at        TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT ck_games_players CHECK (min_players IS NULL OR max_players IS NULL OR min_players <= max_players),
    CONSTRAINT ck_games_owner   CHECK (owner IN ('MINE', 'VUKSA', 'COLAK'))
);

CREATE TABLE expansions (
    bgg_id    INTEGER       PRIMARY KEY,
    game_id   INTEGER       NOT NULL REFERENCES games (bgg_id) ON DELETE CASCADE,
    name      VARCHAR(200)  NOT NULL,
    weight    NUMERIC(3,2)  CHECK (weight BETWEEN 1 AND 5),
    image_url VARCHAR(500),
    owner     VARCHAR(10)   NOT NULL DEFAULT 'MINE',
    CONSTRAINT ck_expansions_owner CHECK (owner IN ('MINE', 'VUKSA', 'COLAK'))
);

CREATE INDEX idx_expansions_game_id ON expansions (game_id);

-- games.expansion_count se sam ažurira kad se ekspanzija doda, obriše ili prebaci na drugu igru
CREATE OR REPLACE FUNCTION sync_expansion_count() RETURNS trigger AS $$
BEGIN
    IF TG_OP IN ('INSERT', 'UPDATE') THEN
        UPDATE games SET expansion_count = (SELECT COUNT(*) FROM expansions WHERE game_id = NEW.game_id)
        WHERE bgg_id = NEW.game_id;
    END IF;
    IF TG_OP IN ('DELETE', 'UPDATE') THEN
        UPDATE games SET expansion_count = (SELECT COUNT(*) FROM expansions WHERE game_id = OLD.game_id)
        WHERE bgg_id = OLD.game_id;
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_expansions_sync
AFTER INSERT OR UPDATE OF game_id OR DELETE ON expansions
FOR EACH ROW EXECUTE FUNCTION sync_expansion_count();

CREATE TABLE game_mechanics (
    game_id  INTEGER      NOT NULL REFERENCES games (bgg_id) ON DELETE CASCADE,
    mechanic VARCHAR(100) NOT NULL,
    PRIMARY KEY (game_id, mechanic)
);

CREATE INDEX idx_game_mechanics_mech ON game_mechanics (mechanic);

CREATE TABLE bgg_catalog (
    bgg_id           INTEGER       PRIMARY KEY,
    name             VARCHAR(200)  NOT NULL,
    weight           NUMERIC(3,2)  CHECK (weight BETWEEN 1 AND 5),
    min_players      INTEGER       CHECK (min_players >= 1),
    max_players      INTEGER       CHECK (max_players >= 1),
    best_players_bgg VARCHAR(20),
    image_url        VARCHAR(500),
    mechanics        VARCHAR(2000),                        -- mehanike razdvojene znakom |
    created_at       TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT ck_catalog_players CHECK (min_players IS NULL OR max_players IS NULL OR min_players <= max_players)
);
