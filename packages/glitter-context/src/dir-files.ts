import path from "node:path";

async function readJsonFile(filePath: string): Promise<unknown> {
  const file = Bun.file(filePath);
  if (!(await file.exists())) {
    throw new Error(`Glitter context file not found: ${filePath}`);
  }
  return await file.json();
}

export async function readDirGraphFiles(dirPath: string): Promise<{
  peopleDocument: unknown;
  relationshipsDocument: unknown;
}> {
  const [peopleDocument, relationshipsDocument] = await Promise.all([
    readJsonFile(path.join(dirPath, "people.json")),
    readJsonFile(path.join(dirPath, "relationships.json")),
  ]);
  return { peopleDocument, relationshipsDocument };
}

export async function readDirBundleFiles(dirPath: string): Promise<{
  peopleDocument: unknown;
  relationshipsDocument: unknown;
  loreDocument: unknown;
  generationStateDocument: unknown;
  styleCards: Record<string, unknown>;
}> {
  const [
    peopleDocument,
    relationshipsDocument,
    loreDocument,
    generationStateDocument,
  ] = await Promise.all([
    readJsonFile(path.join(dirPath, "people.json")),
    readJsonFile(path.join(dirPath, "relationships.json")),
    readJsonFile(path.join(dirPath, "lore.json")),
    readJsonFile(path.join(dirPath, "generation-state.json")),
  ]);

  const styleCardsDir = path.join(dirPath, "style-cards");
  const glob = new Bun.Glob("*_style.json");
  const styleCardFilenames: string[] = [];
  for await (const filename of glob.scan({
    cwd: styleCardsDir,
    absolute: false,
  })) {
    styleCardFilenames.push(filename);
  }
  styleCardFilenames.sort();

  const styleCards: Record<string, unknown> = {};
  for (const filename of styleCardFilenames) {
    const personId = filename.replace(/_style\.json$/u, "");
    styleCards[personId] = await readJsonFile(
      path.join(styleCardsDir, filename),
    );
  }

  return {
    peopleDocument,
    relationshipsDocument,
    loreDocument,
    generationStateDocument,
    styleCards,
  };
}
