/// <reference lib="webworker" />
import { createWriterHost } from '../cache/writerHost';
import { serveWorker } from './rpc';

const host = createWriterHost();

serveWorker(async (request: Parameters<typeof host>[0]) => ({ payload: await host(request) }));
