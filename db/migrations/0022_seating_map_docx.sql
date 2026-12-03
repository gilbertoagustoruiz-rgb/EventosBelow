-- 0022 · El plano también puede venir de un documento Word (se guarda el original)
alter table assets drop constraint if exists assets_content_type_check;
alter table assets add constraint assets_content_type_check
  check (content_type in (
    'image/png', 'image/jpeg', 'image/webp', 'application/pdf',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ));
