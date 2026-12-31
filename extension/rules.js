import frontend from './rules/frontend.js';
import cms from './rules/cms.js';
import infra from './rules/infra.js';
import insights from './rules/insights.js';
import services from './rules/services.js';
import payment from './rules/payment.js';

// Signatures. The number after each pattern is its weight: how certain is the technology if this is the only signal?
//   95+  unambiguous (own host, own global)     70-94  strong     below 70  hint, needs support
//
//   url:    [host/path or regex, weight, fixed version?]   regex group 1 = version (applies everywhere)
//   header: [name, regex, weight]      meta: [name, regex, weight]      cookie: [regex on the name, weight]
//   js:     [path, weight, version regex?]              css: [CSS variable, weight, fixed version?]
//   title:  [regex on the page title, weight]
//   dom:    [selector, weight, attribute with version?]    implies: { technology: percent }
//   script: [regex on inline code, weight, description to display]
//   network: [ASN, ...]  network numbers of the hosting provider, see scripts/build-networks.py
//   logo:   ['visa', ...] normalized names of payment logos (see normalizeLabel in engine.js)
//   unverified: true  = from knowledge only, not confirmed by a site or documentation; caps the confidence at 80%

export const RULES = [...frontend, ...cms, ...infra, ...insights, ...services, ...payment];

export const CATEGORIES = {
  framework: 'Frameworks', cms: 'CMS & Website Builders', shop: 'E-commerce', ui: 'UI & Styling', library: 'Libraries & Fonts',
  backend: 'Backend & Languages', server: 'Web Servers & Proxies', hosting: 'Hosting & CDN', panel: 'Hosting Panels', build: 'Build Tools',
  analytics: 'Analytics & Testing', tags: 'Tag Managers', consent: 'Cookie Consent', ads: 'Advertising', payment: 'Payments', search: 'Search', media: 'Video & Maps', marketing: 'Marketing & Customer Engagement',
  security: 'Security', monitoring: 'Monitoring', standard: 'Web Standards',
};
