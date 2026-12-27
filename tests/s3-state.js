import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";

export function createS3StateMock() {
  const objects = new Map();
  const state = {
    failGet: false,
    failPut: false,
    preconditionOnce: 0,
    puts: [],
    objects,
  };

  const error = (name, status) => {
    const e = new Error(name);
    e.name = name;
    e.$metadata = { httpStatusCode: status };
    return e;
  };

  const send = async (cmd) => {
    if (cmd instanceof GetObjectCommand) {
      if (state.failGet) throw error("AccessDenied", 403);
      const obj = objects.get(cmd.input.Key);
      if (!obj) throw error("NoSuchKey", 404);
      return { ETag: `"${obj.etag}"`, Body: { transformToString: async () => obj.body } };
    }
    if (cmd instanceof PutObjectCommand) {
      state.puts.push(cmd.input);
      if (state.failPut) throw error("AccessDenied", 403);
      const current = objects.get(cmd.input.Key)?.etag || null;
      if (cmd.input.IfMatch && cmd.input.IfMatch !== `"${current}"`) throw error("PreconditionFailed", 412);
      if (cmd.input.IfNoneMatch === "*" && current) throw error("PreconditionFailed", 412);
      if (state.preconditionOnce > 0) {
        state.preconditionOnce -= 1;
        throw error("PreconditionFailed", 412);
      }
      const etag = String(Number(current || 0) + 1);
      objects.set(cmd.input.Key, { body: String(cmd.input.Body), etag });
      return { ETag: `"${etag}"` };
    }
    return {};
  };

  const writeExternally = (key, body) => {
    const current = objects.get(key)?.etag || 0;
    const etag = String(Number(current) + 1);
    objects.set(key, { body: typeof body === "string" ? body : JSON.stringify(body), etag });
  };

  const reset = () => {
    objects.clear();
    state.failGet = false;
    state.failPut = false;
    state.preconditionOnce = 0;
    state.puts = [];
  };

  return { state, send, writeExternally, reset };
}
