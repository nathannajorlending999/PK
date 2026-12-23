// Notes: only formatting is kept, never scripts or links.
const test = require('node:test'), assert = require('node:assert/strict');
const { clean } = require('../lib/notepad');
test('notes keep formatting and drop anything risky', () => {
  assert.equal(clean('<b>Call Ann</b><script>alert(1)</script>'), '<b>Call Ann</b>');
  assert.equal(clean('<span style="color:#ff1f4b;font-size:large" onclick="x()">Hi</span>'), '<span style="color:#ff1f4b;font-size:large">Hi</span>');
  assert.equal(clean('<a href="javascript:x">link</a><img src=x onerror=y>'), 'link');
  assert.equal(clean('<ul class="todo evil"><li class="done">Done</li></ul>'), '<ul class="todo"><li class="done">Done</li></ul>');
  assert.equal(clean('<span style="background:url(x)">a</span>'), '<span>a</span>');
});
