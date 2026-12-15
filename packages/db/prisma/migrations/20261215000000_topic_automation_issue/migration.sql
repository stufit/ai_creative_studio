ALTER TABLE "topic_briefs" ADD COLUMN "automation_issue" TEXT;
COMMENT ON COLUMN "topic_briefs"."automation_issue" IS '출처 및 대본 자동 준비가 보류된 사유 코드.';
