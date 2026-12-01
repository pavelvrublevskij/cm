const path = require('path');
const os = require('os');

const CLAUDE_DIR = path.join(os.homedir(), '.claude');
const CLAUDE_JSON = path.join(os.homedir(), '.claude.json');
const PROJECTS_DIR = path.join(CLAUDE_DIR, 'projects');
const BACKUPS_DIR = path.join(CLAUDE_DIR, 'backups');
const GLOBAL_CLAUDE_MD = path.join(CLAUDE_DIR, 'CLAUDE.md');
const SETTINGS_FILE = path.join(CLAUDE_DIR, 'settings.json');
const MCP_FILE = path.join(CLAUDE_DIR, '.mcp.json');
const KEYBINDINGS_FILE = path.join(CLAUDE_DIR, 'keybindings.json');
const SKILLS_DIR = path.join(CLAUDE_DIR, 'skills');
const AGENTS_DIR = path.join(CLAUDE_DIR, 'agents');
const OUTPUT_STYLES_DIR = path.join(CLAUDE_DIR, 'output-styles');
const PLUGINS_DIR = path.join(CLAUDE_DIR, 'plugins');

const DATA_DIR = process.env.CLAUDE_MANAGER_DATA_DIR
  ? path.resolve(process.env.CLAUDE_MANAGER_DATA_DIR)
  : path.join(__dirname, '..', 'data');
const USAGE_DB = path.join(DATA_DIR, 'usage-index.json');
const APP_CONFIG_FILE = path.join(DATA_DIR, 'app-config.json');
const USAGE_MARKS_FILE = path.join(DATA_DIR, 'usage-marks.json');
const USAGE_MARK_DISMISSED_FILE = path.join(DATA_DIR, 'usage-mark-dismissed.json');
const INSIGHTS_HISTORY_FILE = path.join(DATA_DIR, 'usage-insights-history.json');
const TASK_BOARD_FILE = path.join(DATA_DIR, 'task-board.json');
const TASK_BOARD_WORKFLOWS_FILE = path.join(DATA_DIR, 'task-board-workflows.json');
const PROJECT_FAVORITES_FILE = path.join(DATA_DIR, 'project-favorites.json');
const PROJECT_SECRETS_FILE = path.join(DATA_DIR, 'project-secrets.json');

module.exports = {
  CLAUDE_DIR, CLAUDE_JSON, PROJECTS_DIR, BACKUPS_DIR, GLOBAL_CLAUDE_MD,
  SETTINGS_FILE, MCP_FILE, KEYBINDINGS_FILE,
  SKILLS_DIR, AGENTS_DIR, OUTPUT_STYLES_DIR, PLUGINS_DIR,
  DATA_DIR, USAGE_DB, APP_CONFIG_FILE, USAGE_MARKS_FILE, USAGE_MARK_DISMISSED_FILE, INSIGHTS_HISTORY_FILE,
  TASK_BOARD_FILE, TASK_BOARD_WORKFLOWS_FILE, PROJECT_FAVORITES_FILE, PROJECT_SECRETS_FILE
};
