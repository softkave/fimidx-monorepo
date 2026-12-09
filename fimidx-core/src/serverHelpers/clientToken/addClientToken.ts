import assert from "assert";
import { kOwnServerErrorCodes, OwnServerError } from "../../common/error.js";
import type {
  AddClientTokenEndpointArgs,
  IClientTokenObjRecord,
} from "../../definitions/clientToken.js";
import { kObjTags } from "../../definitions/obj.js";
import type { IPermissionAtom } from "../../definitions/permission.js";
import { kId0 } from "../../definitions/system.js";
import type { IObjStorage } from "../../storage/types.js";
import { setManyObjs } from "../obj/setObjs.js";
import {
  addClientTokenPermissions,
  getOriginalClientTokenPermission,
} from "./addClientTokenPermissions.js";
import { objToClientToken } from "./objToClientToken.js";

export async function addClientToken(params: {
  args: AddClientTokenEndpointArgs;
  by: string;
  byType: string;
  storage?: IObjStorage;
}) {
  const { args, by, byType, storage } = params;
  const {
    name: inputName,
    description,
    projectId: inputProjectId,
    meta,
    permissions,
    groupId,
  } = args;
  const projectId = inputProjectId ?? kId0;
  const date = new Date();
  const name =
    inputName ??
    `token-${date.getTime()}-${date.getDate()}-${date.getMonth()}-${date.getFullYear()}`;
  const objRecord: IClientTokenObjRecord = {
    name,
    description,
    meta,
  };

  const { failedItems, newObjs } = await setManyObjs({
    by,
    byType,
    groupId,
    tag: kObjTags.clientToken,
    input: {
      projectId,
      items: [objRecord],
      conflictOnKeys: ["name", "projectId"],
      onConflict: "fail",
    },
    storage,
  });

  assert.ok(
    failedItems.length === 0,
    new OwnServerError(
      "Failed to add client token",
      kOwnServerErrorCodes.InternalServerError
    )
  );
  assert.ok(
    newObjs.length === 1,
    new OwnServerError(
      "Failed to add client token",
      kOwnServerErrorCodes.InternalServerError
    )
  );

  const clientToken = objToClientToken(newObjs[0], null);

  // Add permissions if provided (entity is set by addClientTokenPermissions)
  if (permissions && permissions.length > 0) {
    const { permissions: managedPermissions } = await addClientTokenPermissions(
      {
        by,
        byType,
        groupId,
        projectId,
        permissions,
        clientTokenId: clientToken.id,
        storage,
      }
    );

    // Transform managed permissions back to original format
    const newPermissions: IPermissionAtom[] = managedPermissions.map(
      (permission) =>
        getOriginalClientTokenPermission({
          permission,
          clientTokenId: clientToken.id,
        })
    );
    clientToken.permissions = newPermissions;
  }

  return { clientToken };
}
