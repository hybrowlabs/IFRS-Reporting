// Desk assets for the app.
//
// These are bundled rather than pointed at directly from app_include_js so that the
// built file carries a content hash. Assets are served with "cache-control: immutable"
// for a year, so a plain path under public/js keeps its name after a deploy and every
// browser goes on running the previous copy.

import "./template_accounts.js";
