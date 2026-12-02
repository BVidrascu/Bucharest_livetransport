// Edit this one line after you deploy the Cloudflare Worker (see README.md).
window.SITE_CONFIG = {
  feed: "https://YOUR-WORKER-NAME.YOUR-SUBDOMAIN.workers.dev/",
  data: "data/",
  every: 15000   // how often to refresh vehicles, in ms (each refresh is one Worker request)
};
