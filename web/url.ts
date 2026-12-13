export function buildProjectUrl(currentHref: string, repoPath?: string): string {
  const url = new URL(currentHref);
  if (repoPath) {
    url.searchParams.set('repo', repoPath);
  } else {
    url.searchParams.delete('repo');
  }
  return `${url.pathname}${url.search}${url.hash}`;
}
