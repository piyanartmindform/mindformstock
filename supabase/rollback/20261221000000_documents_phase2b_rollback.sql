-- Rollback for 20261221000000_documents_phase2b.sql
-- SAFE ONLY while no document has been registered and the project-docs bucket is empty. After go-live, revert the
-- app code instead (the new tables are additive; old code never reads them). Never delete stored files without
-- owner approval.

begin;

do $$
declare n int; m int;
begin
  select count(*) into n from project_documents_mf;
  select count(*) into m from storage.objects where bucket_id = 'project-docs';
  if n > 0 or m > 0 then
    raise exception 'Rollback aborted: % document row(s), % stored file(s) in project-docs. Revert app code instead.', n, m;
  end if;
end $$;

drop function if exists import_quotation_from_document(uuid, uuid, text, jsonb, jsonb, jsonb, jsonb, jsonb, uuid);
drop function if exists mf_baht_text(numeric);
drop function if exists link_project_document(uuid, uuid);
drop function if exists restore_project_document(uuid);
drop function if exists archive_project_document(uuid, text);
drop function if exists register_project_document(uuid, text, text, bigint, text, text, uuid, text);
drop function if exists mf_document_ext(text);
drop function if exists mf_document_kind(text);

drop policy if exists project_docs_admin_read on storage.objects;
drop policy if exists project_docs_admin_upload on storage.objects;
delete from storage.buckets where id = 'project-docs';

-- restore the 2A event list (no 'imported' rows can exist: imports need a document)
alter table quotation_events_mf drop constraint if exists quotation_events_mf_action_check;
alter table quotation_events_mf add constraint quotation_events_mf_action_check
  check (action in ('created','edited','confirmed','superseded','reconfirmed','voided','revision_created'));

drop table if exists document_extractions_mf;
drop table if exists project_documents_mf;

commit;
