-- Add freeform text fields for LLM-based battle evaluation
-- These fields are used in AI prompts for match judgment

BEGIN;

ALTER TABLE characters ADD COLUMN abilities VARCHAR(2000) NOT NULL DEFAULT '';
ALTER TABLE characters ADD COLUMN fighting_style VARCHAR(1000) NOT NULL DEFAULT '';
ALTER TABLE characters ADD COLUMN weaknesses VARCHAR(1000) NOT NULL DEFAULT '';
ALTER TABLE characters ADD COLUMN lore VARCHAR(2000) NOT NULL DEFAULT '';

-- Add CHECK constraints for the new fields
ALTER TABLE characters ADD CONSTRAINT chk_characters_abilities_length
  CHECK (char_length(abilities) <= 2000);
ALTER TABLE characters ADD CONSTRAINT chk_characters_fighting_style_length
  CHECK (char_length(fighting_style) <= 1000);
ALTER TABLE characters ADD CONSTRAINT chk_characters_weaknesses_length
  CHECK (char_length(weaknesses) <= 1000);
ALTER TABLE characters ADD CONSTRAINT chk_characters_lore_length
  CHECK (char_length(lore) <= 2000);

COMMIT;
