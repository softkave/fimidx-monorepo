import type { ICallback } from "../../definitions/callback.js";
import { kObjTags } from "../../definitions/obj.js";
import type { IObjStorage } from "../../storage/types.js";
import { getManyObjs } from "../obj/getObjs.js";
import { objToCallback } from "./objToCallback.js";

export async function getCallbackById(params: {
  callbackId: string;
  storage?: IObjStorage;
}): Promise<ICallback | null> {
  const { callbackId, storage } = params;
  const result = await getManyObjs({
    objQuery: {
      metaQuery: { id: { eq: callbackId } },
    },
    tag: kObjTags.callback,
    limit: 1,
    storage,
  });

  if (!result.objs.length) {
    return null;
  }

  return objToCallback<ICallback>(result.objs[0]);
}
