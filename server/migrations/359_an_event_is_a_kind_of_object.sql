/*
 * An event is a kind of object, the fifth entity,
 * by decision of 1 December 2026.
 *
 * On its own, before 360: a value added to an enum cannot be used in the
 * transaction that adds it, and 360's functions and policies name it. The
 * runner applies this one outside a transaction (`outsideATransaction`).
 */
alter type object_kind add value if not exists 'event';
