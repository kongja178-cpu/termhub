// "8080:10.0.0.5:80, 3390:host:3389" (optional leading "L:" and bind address are accepted)
export function parseTunnels(spec?: string): { lport: number; host: string; rport: number }[] {
  return (spec || '').split(/[,;\n]+/).map(x => x.trim().replace(/^L:/i, '')).filter(Boolean).map(t => {
    const parts = t.split(':'); if (parts.length === 4) parts.shift(); // drop bind address
    const [lport, host, rport] = parts;
    if (!/^\d+$/.test(lport) || !host || !/^\d+$/.test(rport)) throw new Error(`Bad tunnel "${t}" (use localPort:host:remotePort)`);
    return { lport: Number(lport), host, rport: Number(rport) };
  });
}
