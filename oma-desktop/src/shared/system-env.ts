/**
 * What a program needs from Windows to run at all: without SystemRoot, for example, Python has no random numbers and no network. Only
 * these names are passed on. The person's own settings, such as their PATH or keys in their environment, stay out of OMA, as on a Mac.
 */
const names = ['SystemRoot', 'windir', 'SystemDrive', 'ComSpec', 'PATHEXT', 'OS', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'PROCESSOR_IDENTIFIER',
  'ProgramData', 'ALLUSERSPROFILE', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'CommonProgramFiles', 'USERNAME', 'USERDOMAIN', 'COMPUTERNAME', 'TEMP', 'TMP'];

export const systemEnv = (env: NodeJS.ProcessEnv = process.env, windows = process.platform === 'win32'): Record<string, string> =>
  windows ? Object.fromEntries(names.flatMap(name => env[name] ? [[name, env[name]!]] : [])) : {};

/** The folders with the system's own programs, last in every PATH. */
export const systemPath = (env: NodeJS.ProcessEnv = process.env, windows = process.platform === 'win32'): string[] => {
  if (!windows) return ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  const root = env.SystemRoot ?? 'C:\\Windows';
  return [`${root}\\System32`, root, `${root}\\System32\\Wbem`, `${root}\\System32\\WindowsPowerShell\\v1.0`];
};

/**
 * The person's folders for a part that keeps its own files there. Windows has more names for them than HOME, and a program that found the
 * real ones would write into the person's own folders. The same as `homeEnv` in oma-cli/src/native-agent.ts, for the parts that it doesn't start.
 */
export const homeEnv = (home: string, windows = process.platform === 'win32'): Record<string, string> =>
  windows ? { HOME: home, USERPROFILE: home, APPDATA: `${home}\\AppData\\Roaming`, LOCALAPPDATA: `${home}\\AppData\\Local` } : { HOME: home };
