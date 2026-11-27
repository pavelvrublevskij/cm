const ProjectSettings = {
  async load(slug) {
    const container = document.getElementById('proj-settings-content');
    showLoading(container);
    try {
      const data = await api(`/api/project-settings/${slug}`);
      const secrets = await api(`/api/project-secrets/${encodeURIComponent(slug)}`);
      container.innerHTML = `
        <h3 style="margin-bottom:8px">Local Settings <span style="font-size:12px;color:var(--text-muted)">(gitignored)</span></h3>
        <p style="font-size:12px;color:var(--text-muted);margin-bottom:12px">${escapeHtml(data.localPath)}</p>
        <textarea id="proj-local-settings" class="json-editor" rows="12">${escapeHtml(JSON.stringify(data.local, null, 2))}</textarea>
        <div class="btn-group" style="margin:12px 0 24px">
          <button class="btn btn-primary" onclick="ProjectSettings.saveLocal('${slug}')">Save Local</button>
        </div>
        <h3 style="margin-bottom:8px">Shared Settings <span style="font-size:12px;color:var(--text-muted)">(committed to git)</span></h3>
        <p style="font-size:12px;color:var(--text-muted);margin-bottom:12px">${escapeHtml(data.sharedPath)}</p>
        <textarea id="proj-shared-settings" class="json-editor" rows="12">${escapeHtml(JSON.stringify(data.shared, null, 2))}</textarea>
        <div class="btn-group" style="margin-top:12px">
          <button class="btn btn-primary" onclick="ProjectSettings.saveShared('${slug}')">Save Shared</button>
        </div>
        <div id="proj-secrets">${ProjectSettings.secretsHtml(slug, secrets.names)}</div>
      `;
    } catch (e) {
      container.innerHTML = `<div class="empty-state"><p>Could not load: ${escapeHtml(e.message)}</p></div>`;
    }
  },

  /**
   * The project's secrets: names only (values never come back from CM), add or replace, delete.
   * Pure, for tests.
   */
  secretsHtml(slug, names) {
    const s = escapeAttr(JSON.stringify(slug));
    const rows = names.map(name => `<div class="proj-secrets-row">
        <code>${escapeHtml(name)}</code><span style="color:var(--text-muted)">&bull;&bull;&bull;&bull;&bull;&bull;</span>
        <button class="btn btn-sm btn-danger" onclick="ProjectSettings.deleteSecret(${s}, ${escapeAttr(JSON.stringify(name))})" aria-label="Delete ${escapeAttr(name)}">Delete</button>
      </div>`).join('');
    return `<h3 style="margin:24px 0 8px">Secrets <span style="font-size:12px;color:var(--text-muted)">(kept by CM, never in the project)</span></h3>
      <p style="font-size:12px;color:var(--text-muted);margin-bottom:12px">API keys set as environment variables only for Task Board remote stages. Values are never shown again; save a name again to replace its value.</p>
      ${rows || '<p style="font-size:12px;color:var(--text-muted)">No secrets</p>'}
      <div class="proj-secrets-add">
        <input type="text" id="proj-secret-name" placeholder="NAME, e.g. GITLAB_API_KEY" aria-label="Secret name" autocomplete="off">
        <input type="password" id="proj-secret-value" placeholder="Value" aria-label="Secret value" autocomplete="new-password">
        <button class="btn btn-primary" onclick="ProjectSettings.saveSecret(${s})">Save secret</button>
      </div>`;
  },

  async saveSecret(slug) {
    const nameEl = document.getElementById('proj-secret-name');
    const valueEl = document.getElementById('proj-secret-value');
    const name = nameEl.value.trim();
    try {
      const data = await api(`/api/project-secrets/${encodeURIComponent(slug)}/${encodeURIComponent(name)}`, { method: 'PUT', body: { value: valueEl.value } });
      document.getElementById('proj-secrets').innerHTML = ProjectSettings.secretsHtml(slug, data.names);
      toast(`Secret ${name} saved`);
    } catch (e) { toast(e.message, 'error'); }
  },

  async deleteSecret(slug, name) {
    try {
      const data = await api(`/api/project-secrets/${encodeURIComponent(slug)}/${encodeURIComponent(name)}`, { method: 'DELETE' });
      document.getElementById('proj-secrets').innerHTML = ProjectSettings.secretsHtml(slug, data.names);
      toast(`Secret ${name} deleted`);
    } catch (e) { toast(e.message, 'error'); }
  },

  async saveLocal(slug) {
    const content = document.getElementById('proj-local-settings').value;
    try {
      const data = JSON.parse(content);
      await api(`/api/project-settings/${slug}/local`, { method: 'PUT', body: data });
      toast('Local settings saved');
    } catch (e) { toast(e.message, 'error'); }
  },

  async saveShared(slug) {
    const content = document.getElementById('proj-shared-settings').value;
    try {
      const data = JSON.parse(content);
      await api(`/api/project-settings/${slug}/shared`, { method: 'PUT', body: data });
      toast('Shared settings saved');
    } catch (e) { toast(e.message, 'error'); }
  }
};
