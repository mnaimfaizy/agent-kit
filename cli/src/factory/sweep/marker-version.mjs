// The format version of every tracker marker the Factory writes (spec #500,
// Markers; docs/factory/markers.md). A marker names its version right after its
// own name, `<!-- factory:<name> v=1 ... -->`. The version this Kit writes is
// MARKER_VERSION. A marker with no `v` is the previous version, written before
// versions existed, and a reader reads it with the same fields, so an upgrade
// needs no drain: markers already on the tracker stay readable. A marker that
// names a version this reader does not know is not read at all, as no marker.

export const MARKER_VERSION = 1;

/** What a writer puts after the marker's name. */
export const VERSION_TOKEN = ` v=${MARKER_VERSION}`;

/** What a reader's pattern puts after the marker's name: this version or the previous one (none). */
export const VERSION_PATTERN = `(?: v=${MARKER_VERSION})?`;
