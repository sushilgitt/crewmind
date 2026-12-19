/*
 * Brazilian Portuguese, the product's third language.
 *
 * `pt` beside `en` and `fr` wherever a language is kept: what somebody
 * reads the product in (migration 142), and the language a feedback page's
 * visitor asked in, which their mail is sent in (migration 201). One code,
 * not `pt-BR`: there is one Portuguese, Brazil's, and a browser set to
 * Portugal's reads it too. Nothing is rewritten — every row already says
 * `en`, `fr` or null, and still does.
 *
 * `language_of` and `language_said` answer the column as it is, so they
 * answer `pt` without a change.
 */
alter table app_user drop constraint app_user_language_check;
alter table app_user add constraint app_user_language_check check (language in ('en', 'fr', 'pt'));

alter table feedback_person drop constraint feedback_person_language_check;
alter table feedback_person add constraint feedback_person_language_check check (language in ('en', 'fr', 'pt'));
