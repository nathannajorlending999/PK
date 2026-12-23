// The app's name, and the pages it hands out. The logo pictures are in public/.
const path = require('path'), express = require('express');
const APP = 'PK', pub = path.join(__dirname, '..', 'public');
const pages = (_env, opts) => express.static(pub, opts);
module.exports = { APP, pages };
