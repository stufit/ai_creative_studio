-- Posting platforms of a rights record (user decision 2026-12-13): runtime names YOUTUBE_SHORTS / INSTAGRAM_REELS /
-- TIKTOK / OTHER. Approval and publishing refuse a channel whose platform some rights record of the project does not list.

-- Legacy rows that used the database enum names are rewritten to the runtime names (no row is dropped).
UPDATE "rights_records"
SET "allowed_platforms" = ARRAY(
  SELECT DISTINCT CASE x WHEN 'YOUTUBE' THEN 'YOUTUBE_SHORTS' WHEN 'INSTAGRAM' THEN 'INSTAGRAM_REELS' ELSE x END
  FROM unnest("allowed_platforms") AS x
)
WHERE "allowed_platforms" && ARRAY['YOUTUBE', 'INSTAGRAM']::text[];

ALTER TABLE "rights_records" ADD CONSTRAINT "rights_records_allowed_platforms_check"
  CHECK ("allowed_platforms" <@ ARRAY['YOUTUBE_SHORTS', 'INSTAGRAM_REELS', 'TIKTOK', 'OTHER']::text[]);

COMMENT ON COLUMN "rights_records"."allowed_platforms" IS '게시가 허용된 플랫폼 목록. 런타임 이름으로 저장한다(YOUTUBE_SHORTS, INSTAGRAM_REELS, TIKTOK, OTHER). 승인·게시 시 프로젝트가 쓰는 모든 권리 기록이 채널의 플랫폼을 포함해야 한다.';
