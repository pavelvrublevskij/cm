const router = require('express').Router();
const { wrapRoute } = require('../lib/file-helpers');
const secrets = require('../lib/project-secrets');

function send(res, result) {
  if (result.notFound) return res.status(404).json({ error: 'Not found' });
  if (result.error) return res.status(400).json({ error: result.error });
  res.json(result);
}

/** GET /api/project-secrets/:slug — { names }: the project's secret names, never their values */
router.get('/:slug', wrapRoute((req, res) => {
  res.json({ names: secrets.names(req.params.slug) });
}));

/** PUT /api/project-secrets/:slug/:name — { value }: add or replace a secret → { names } */
router.put('/:slug/:name', wrapRoute((req, res) => {
  send(res, secrets.setSecret(req.params.slug, req.params.name, (req.body || {}).value));
}));

/** DELETE /api/project-secrets/:slug/:name → { names } */
router.delete('/:slug/:name', wrapRoute((req, res) => {
  send(res, secrets.deleteSecret(req.params.slug, req.params.name));
}));

module.exports = router;
