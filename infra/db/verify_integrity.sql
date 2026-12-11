-- Integrity smoke test for migrations M0+M1. Runs in one transaction and ROLLS BACK: leaves no data.
-- Usage: docker exec -i ai_creative_studio-postgres-1 psql -U shortform -d shortform -v ON_ERROR_STOP=1 -q < infra/db/verify_integrity.sql
BEGIN;
CREATE FUNCTION pg_temp.expect_fail(label text, stmt text, want_state text) RETURNS void AS $$
BEGIN
  BEGIN
    EXECUTE stmt;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = want_state THEN RAISE NOTICE 'PASS  % (rejected: SQLSTATE %)', label, SQLSTATE; RETURN;
    ELSE RAISE EXCEPTION 'FAIL  %: wrong error % %', label, SQLSTATE, SQLERRM; END IF;
  END;
  RAISE EXCEPTION 'FAIL  %: statement was accepted', label;
END; $$ LANGUAGE plpgsql;

DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' AND table_name <> '_prisma_migrations';
  IF n <> 44 THEN RAISE EXCEPTION 'FAIL  table count % <> 44', n; END IF;
  RAISE NOTICE 'PASS  44 domain tables exist';
  SELECT count(*) INTO n FROM pg_trigger WHERE NOT tgisinternal AND tgname ~ '(immutable|append_only)$';
  IF n <> 7 THEN RAISE EXCEPTION 'FAIL  trigger count % <> 7', n; END IF;
  RAISE NOTICE 'PASS  7 immutability/append-only triggers exist';
END $$;

-- fixtures: two workspaces (A, B)
INSERT INTO users(id,email,display_name) VALUES ('00000000-0000-0000-0000-0000000000a1','a@test.invalid','A');
INSERT INTO workspaces(id,name,owner_id) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','ws-a','00000000-0000-0000-0000-0000000000a1'),
 ('bbbbbbbb-0000-0000-0000-000000000001','ws-b','00000000-0000-0000-0000-0000000000a1');
INSERT INTO rights_records(id,workspace_id,subject_type,permission_status) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','PRODUCT','APPROVED'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000001','PRODUCT','APPROVED');
INSERT INTO brands(id,workspace_id,name) VALUES ('aaaaaaaa-0000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','brand');
INSERT INTO brand_versions(id,workspace_id,brand_id,version_no,colors_json,font_json,restrictions_json) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000004','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000003',1,'{}','{}','{}');
INSERT INTO products(id,workspace_id,source,name) VALUES ('aaaaaaaa-0000-0000-0000-000000000005','aaaaaaaa-0000-0000-0000-000000000001','OWN','p');
INSERT INTO product_versions(id,workspace_id,product_id,version_no,category,name,attributes_json,brand_version_id,rights_id) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000006','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000005',1,'GENERAL','p v1','{}','aaaaaaaa-0000-0000-0000-000000000004','aaaaaaaa-0000-0000-0000-000000000002');
INSERT INTO projects(id,workspace_id,purpose,format,style,execution_mode,optimization_goal,duration_sec,language,max_cost_krw,config_json,updated_at) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000007','aaaaaaaa-0000-0000-0000-000000000001','ENTERTAINMENT','DANCE','CINEMATIC','LOCAL_ONLY','RETENTION',30,'ko-KR',15000,'{}',now());
INSERT INTO cost_ledger(id,workspace_id,project_id,type,amount_krw,event_key) VALUES
 (gen_random_uuid(),'aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000007','RESERVE',3000,'evt-1');

-- immutability / append-only
SELECT pg_temp.expect_fail('immutable product_versions UPDATE', $q$UPDATE product_versions SET name='changed'$q$, '23000');
SELECT pg_temp.expect_fail('immutable product_versions DELETE', $q$DELETE FROM product_versions$q$, '23000');
SELECT pg_temp.expect_fail('immutable brand_versions UPDATE',   $q$UPDATE brand_versions SET version_no=2$q$, '23000');
SELECT pg_temp.expect_fail('append-only cost_ledger UPDATE',    $q$UPDATE cost_ledger SET amount_krw=1$q$, '23000');
SELECT pg_temp.expect_fail('append-only cost_ledger DELETE',    $q$DELETE FROM cost_ledger$q$, '23000');
-- idempotency
SELECT pg_temp.expect_fail('ledger duplicate event_key', $q$INSERT INTO cost_ledger(id,workspace_id,project_id,type,amount_krw,event_key) VALUES (gen_random_uuid(),'aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000007','RESERVE',3000,'evt-1')$q$, '23505');
SELECT pg_temp.expect_fail('generation_jobs duplicate (workspace, logical_key)', $q$INSERT INTO generation_jobs(id,workspace_id,project_id,node_key,capability,logical_key,input_hash,updated_at) VALUES
  (gen_random_uuid(),'aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000007','motion','MOTION_TRANSFER','lk','h',now()),
  (gen_random_uuid(),'aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000007','motion','MOTION_TRANSFER','lk','h',now())$q$, '23505');
-- cross-workspace references (workspace B row pointing at workspace A parents)
SELECT pg_temp.expect_fail('cross-workspace product_version -> product/brand/rights', $q$INSERT INTO product_versions(id,workspace_id,product_id,version_no,category,name,attributes_json,brand_version_id,rights_id) VALUES
  (gen_random_uuid(),'bbbbbbbb-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000005',2,'GENERAL','x','{}','aaaaaaaa-0000-0000-0000-000000000004','bbbbbbbb-0000-0000-0000-000000000002')$q$, '23503');
SELECT pg_temp.expect_fail('cross-workspace ledger -> project', $q$INSERT INTO cost_ledger(id,workspace_id,project_id,type,amount_krw,event_key) VALUES (gen_random_uuid(),'bbbbbbbb-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000007','RESERVE',1,'evt-x')$q$, '23503');
SELECT pg_temp.expect_fail('cross-workspace campaign -> product_version', $q$INSERT INTO campaigns(id,workspace_id,name,purpose,budget_krw,goal,product_version_id,brand_version_id) VALUES (gen_random_uuid(),'bbbbbbbb-0000-0000-0000-000000000001','c','OWN_PRODUCT',0,'CONVERSIONS','aaaaaaaa-0000-0000-0000-000000000006','aaaaaaaa-0000-0000-0000-000000000004')$q$, '23503');
-- CHECK constraints
SELECT pg_temp.expect_fail('CHECK auto_publish = false', $q$UPDATE projects SET auto_publish = true$q$, '23514');
SELECT pg_temp.expect_fail('CHECK LOCAL_ONLY => no cloud fallback', $q$UPDATE projects SET allow_cloud_fallback = true$q$, '23514');
SELECT pg_temp.expect_fail('CHECK CLOUD_ONLY => no cloud fallback', $q$UPDATE projects SET execution_mode='CLOUD_ONLY', allow_cloud_fallback = true$q$, '23514');
SELECT pg_temp.expect_fail('CHECK max_cost_krw >= 0', $q$UPDATE projects SET max_cost_krw = -1$q$, '23514');
SELECT pg_temp.expect_fail('CHECK duration 5..60 (upper)', $q$UPDATE projects SET duration_sec = 61$q$, '23514');
SELECT pg_temp.expect_fail('CHECK duration 5..60 (lower)', $q$UPDATE projects SET duration_sec = 4$q$, '23514');
SELECT pg_temp.expect_fail('CHECK entertainment goal', $q$UPDATE projects SET optimization_goal = 'CONVERSIONS'$q$, '23514');
SELECT pg_temp.expect_fail('CHECK ledger amount >= 0', $q$INSERT INTO cost_ledger(id,workspace_id,project_id,type,amount_krw,event_key) VALUES (gen_random_uuid(),'aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000007','SETTLE',-5,'evt-neg')$q$, '23514');
SELECT pg_temp.expect_fail('CHECK PAID_API_CALL authorization needs cap', $q$INSERT INTO admin_authorizations(id,workspace_id,project_id,kind,scope_json,approved_by_id) VALUES (gen_random_uuid(),'aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000007','PAID_API_CALL','{}','00000000-0000-0000-0000-0000000000a1')$q$, '23514');
-- positive control: HYBRID may enable fallback
UPDATE projects SET execution_mode='HYBRID', allow_cloud_fallback=true;
DO $$ BEGIN RAISE NOTICE 'PASS  positive control: HYBRID + allow_cloud_fallback accepted'; END $$;
ROLLBACK;
