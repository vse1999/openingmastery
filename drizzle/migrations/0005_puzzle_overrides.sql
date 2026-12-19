ALTER TABLE courses ADD COLUMN puzzle_first_move_auto integer NOT NULL DEFAULT 0;
ALTER TABLE courses ADD COLUMN treat_as_exercises integer NOT NULL DEFAULT 0;
ALTER TABLE chapters ADD COLUMN exercise_override integer;
ALTER TABLE chapters ADD COLUMN first_move_auto_override integer;
