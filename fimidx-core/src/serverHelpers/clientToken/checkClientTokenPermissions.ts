import { first, isString } from "lodash-es";
import { jsRecordToObjRecordQueryList } from "../../common/obj.js";
import type {
  CheckClientTokenPermissionsEndpointArgs,
  CheckClientTokenPermissionsEndpointResponse,
} from "../../definitions/clientToken.js";
import { kId0 } from "../../definitions/system.js";
import type { IObjStorage } from "../../storage/types.js";
import { getPermissions } from "../permission/getPermissions.js";
import { getFimidxManagedClientTokenPermission } from "./addClientTokenPermissions.js";

export async function checkClientTokenPermissions(params: {
  args: CheckClientTokenPermissionsEndpointArgs;
  storage?: IObjStorage;
}) {
  const { args, storage } = params;
  const { query, items } = args;
  const { projectId: inputProjectId, clientTokenId, groupId } = query;
  const projectId = inputProjectId ?? kId0;

  const permissions = await Promise.all(
    items.map(async (item) => {
      // Transform the permission to the managed format that's stored in the
      // database
      const managedPermission = getFimidxManagedClientTokenPermission({
        permission: item,
        clientTokenId,
        groupId,
      });

      const { permissions } = await getPermissions({
        args: {
          query: {
            projectId,
            groupId: groupId ? { eq: groupId } : undefined,
            entity: isString(managedPermission.entity)
              ? { eq: managedPermission.entity }
              : jsRecordToObjRecordQueryList(managedPermission.entity),
            action: isString(managedPermission.action)
              ? { eq: managedPermission.action }
              : jsRecordToObjRecordQueryList(managedPermission.action),
            target: isString(managedPermission.target)
              ? { eq: managedPermission.target }
              : jsRecordToObjRecordQueryList(managedPermission.target),
          },
          limit: 1,
        },
        storage,
      });

      return first(permissions);
    })
  );

  const response: CheckClientTokenPermissionsEndpointResponse = {
    results: permissions.map((permission) => ({
      isPermitted: !!permission && permission.granted !== false,
    })),
  };

  return response;
}
