import frontend from './rules/frontend.js';
import cms from './rules/cms.js';
import infra from './rules/infra.js';
import insights from './rules/insights.js';
import services from './rules/services.js';

// Signaturen. Die Zahl hinter jedem Muster ist das Gewicht: wie sicher belegt dieses Signal allein die Technologie?
//   95+  eindeutig (eigener Host, eigenes Global)     70-94  stark     unter 70  Indiz, braucht Verstärkung
//
//   url:    [Host/Pfad oder Regex, Gewicht, feste Version?]   Regex-Gruppe 1 = Version (gilt überall)
//   header: [Name, Regex, Gewicht]      meta: [Name, Regex, Gewicht]      cookie: [Regex auf Namen, Gewicht]
//   js:     [Pfad, Gewicht, Versions-Regex?]              css: [CSS-Variable, Gewicht, feste Version?]
//   title:  [Regex auf Seitentitel, Gewicht]
//   dom:    [Selektor, Gewicht, Attribut mit Version?]    implies: { Technologie: Prozent }
//   unverified: true  = nur aus Wissen, an keiner Seite oder Doku bestätigt; begrenzt die Sicherheit auf 80 %

export const RULES = [...frontend, ...cms, ...infra, ...insights, ...services];

export const CATEGORIES = {
  framework: 'Frameworks', cms: 'CMS & Website-Baukästen', shop: 'Shopsysteme', ui: 'UI & Styling', library: 'Bibliotheken & Schriften',
  backend: 'Backend & Sprachen', server: 'Webserver & Proxys', hosting: 'Hosting & CDN', panel: 'Hosting-Panels', build: 'Build-Werkzeuge',
  analytics: 'Analyse & Tests', tags: 'Tag-Manager', consent: 'Cookie-Einwilligung', ads: 'Werbung', payment: 'Bezahlen', search: 'Suche', media: 'Video & Karten', marketing: 'Marketing & Kundenkontakt',
  security: 'Sicherheit', monitoring: 'Monitoring', standard: 'Webstandards',
};
