-- Notes that search gave up on before long lists could be cut into sections get another try.
-- The list of given-up files is cleared, and the next index run checks every note again. Notes
-- already indexed are only compared, so it costs little.
DELETE FROM meta WHERE key IN ('index_problems', 'indexed_commit');
