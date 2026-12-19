/**
 * Ready-to-copy examples for the panel, with the user's own address and
 * token in them. The panel shows them with the token left out and copies
 * them with it. No ctx.
 */

export interface Example {
  id: string
  title: string
  /** A line on what it's for. */
  hint: string
  text: string
}

export const TOKEN_PLACEHOLDER = 'YOUR-TOKEN'

/**
 * `local` is this computer's address (http://127.0.0.1:6969/plugins/phbridge/),
 * `lan` one on the network, for Home Assistant on another machine.
 */
export function examples(o: { local: string, lan: string | null, token: string }): Example[] {
  const { local, token } = o
  const lan = o.lan ?? local.replace('127.0.0.1', '<this computer\'s address>')
  return [
    {
      id: 'curl',
      title: 'curl',
      hint: 'From a terminal on this computer. Each line is one call.',
      text: [
        `curl "${local}state" -H "Authorization: Bearer ${token}"`,
        `curl "${local}pulse?ms=1500&spm=140&depth=1&token=${token}"`,
        `curl "${local}edge?token=${token}"`,
        `curl "${local}intensity?percent=60&token=${token}"`,
        `curl "${local}pattern?actions=0:10,400:90,800:10&loop=1&token=${token}"`,
        `curl "${local}release?token=${token}"`,
        `curl "${local}notify?text=Hello%20from%20curl&token=${token}"`,
      ].join('\n'),
    },
    {
      id: 'streamerbot',
      title: 'Streamer.bot',
      hint: 'A Fetch URL sub-action, in an action a channel point reward or a command triggers.',
      text: `${local}pulse?ms=2000&spm=150&depth=1&from=Streamer.bot&token=${token}`,
    },
    {
      id: 'homeassistant',
      title: 'Home Assistant',
      hint: 'In configuration.yaml. From another machine, switch off Only this computer first.',
      text: [
        'rest_command:',
        '  playhound_edge:',
        `    url: "${lan}edge"`,
        '    method: post',
        '    headers:',
        `      authorization: "Bearer ${token}"`,
        '  playhound_intensity:',
        `    url: "${lan}intensity"`,
        '    method: post',
        '    headers:',
        `      authorization: "Bearer ${token}"`,
        '    content_type: "application/json"',
        '    payload: \'{"level": {{ level }}}\'',
        '',
        '# Then, in an automation or a script:',
        '#   action: rest_command.playhound_intensity',
        '#   data:',
        '#     level: 0.6',
      ].join('\n'),
    },
    {
      id: 'js',
      title: 'JavaScript: hear events',
      hint: 'Node 18+ or a web page (an OBS browser source too). Waits for events, 15 s at a time.',
      text: [
        `const base = '${local}'`,
        `const token = '${token}'`,
        'let since // none on the first call: only what happens from now on',
        'for (;;) {',
        '  try {',
        '    const q = new URLSearchParams({ wait: \'15\', token })',
        '    if (since !== undefined)',
        '      q.set(\'since\', String(since))',
        '    const page = await (await fetch(`${base}events?${q}`)).json()',
        '    if (!page.ok)',
        '      throw new Error(page.error)',
        '    since = page.seq',
        '    for (const e of page.events)',
        '      console.log(e.event, e.data) // play, pause, edge, finish, intensity…',
        '  }',
        '  catch (err) {',
        '    console.warn(err)',
        '    await new Promise(r => setTimeout(r, 3000))',
        '  }',
        '}',
      ].join('\n'),
    },
  ]
}
