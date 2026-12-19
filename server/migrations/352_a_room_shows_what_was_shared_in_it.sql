/*
 * What was shared in a room.
 *
 * `GET /api/conversations/:id/shared?kind=media|files|links` reads the
 * room's pictures and videos, its other files and its links, newest first,
 * a page at a time. Each kind is read from the head of an index in that
 * order, so a page stops once it has a page: the load table has a
 * channel with a million messages, and a scan of all of them for the few
 * that hold an address is a second to open a panel.
 *
 * Changes no rows; adds two functions and two indexes.
 */

/* Whether a file is a picture or a video — what the Media tab holds. Every
   other upload is the Files tab's. */
create function shown_as_media(content_type text) returns boolean
  language sql immutable parallel safe
  as $$ select coalesce(content_type like 'image/%' or content_type like 'video/%', false) $$;

/* A file sent in a room: put there by a message (`origin_type`), still
   there. Its kind beside the room, so each tab reads its own rows. */
/* Asked by every write of a file, whoever writes it — an index's
   expression runs as the writer. Nothing in it reads a table. */
grant execute on function shown_as_media(text) to tracker_app, tracker_worker, tracker_auth;

create index file_shared_in_room on file (conversation_id, shown_as_media(content_type), created_at desc, id desc)
  where origin_type = 'message' and deleted_at is null and conversation_id is not null;

/* Whether a body may hold an address: words with `http://`, `https://` or
   `www.` in them, a link, or a link's card. Only which messages to look
   at — which addresses they hold, and where each ends, is read by the
   server with the one rule every client links by (`addresses()` in the
   shared schema, `docs/specs/rich-text.md`), so a message this lets
   through may still hold none: one whose only address is in code. */
create function may_hold_address(body jsonb) returns boolean
  language sql immutable parallel safe
  as $$
    select coalesce(
      jsonb_path_exists(body, 'lax $.** ? (@.type == "text" && @.text like_regex "(https?://|www\\.)" flag "i")', '{}', true)
        or jsonb_path_exists(body, 'lax $.**.marks ? (@.type == "link")', '{}', true)
        or jsonb_path_exists(body, 'lax $.** ? (@.type == "preview")', '{}', true),
      false)
  $$;

grant execute on function may_hold_address(jsonb) to tracker_app, tracker_worker, tracker_auth;

create index message_with_addresses on message (conversation_id, created_at desc, id desc)
  where deleted_at is null and may_hold_address(body);
