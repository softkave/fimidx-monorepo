import {
  CallbacksQuery,
  ICallback,
  UpdateCallbackFields,
} from 'fimidx-core/definitions/callback';
import {IObjSort} from 'fimidx-core/definitions/obj';
import {IObjRecordQueryItem} from 'fimidx-core/definitions/obj';
import {Duration} from 'fimidx-core/definitions/other';
import {mfdocConstruct} from 'mfdoc';
import {kDateOrNumber, kDateOrNumberOrNull} from '../utils.js';

const field = mfdocConstruct.constructObjectField;
const string = () => mfdocConstruct.constructString({});
const number = () => mfdocConstruct.constructNumber({});
const nullableString = () =>
  mfdocConstruct.constructOrCombination({
    types: [string(), mfdocConstruct.constructNull({})],
  });
const kDuration = mfdocConstruct.constructObject<Duration>({
  name: 'Duration',
  fields: {
    years: field({required: false, data: number()}),
    months: field({required: false, data: number()}),
    weeks: field({required: false, data: number()}),
    days: field({required: false, data: number()}),
    hours: field({required: false, data: number()}),
    minutes: field({required: false, data: number()}),
    seconds: field({required: false, data: number()}),
    milliseconds: field({required: false, data: number()}),
  },
});
const kNumericValue = mfdocConstruct.constructOrCombination({
  types: [string(), number(), kDuration],
});

export const kStringMetaQuery = mfdocConstruct.constructObject({
  name: 'StringMetaQuery',
  fields: {
    eq: field({required: false, data: string()}),
    neq: field({required: false, data: string()}),
    in: field({
      required: false,
      data: mfdocConstruct.constructArray({type: string()}),
    }),
    not_in: field({
      required: false,
      data: mfdocConstruct.constructArray({type: string()}),
    }),
    like: field({required: false, data: string()}),
  },
});

export const kNumberMetaQuery = mfdocConstruct.constructObject({
  name: 'NumberMetaQuery',
  fields: {
    eq: field({required: false, data: mfdocConstruct.constructOrCombination({types: [number(), string()]})}),
    neq: field({required: false, data: mfdocConstruct.constructOrCombination({types: [number(), string()]})}),
    in: field({required: false, data: mfdocConstruct.constructArray({type: mfdocConstruct.constructOrCombination({types: [number(), string()]})})}),
    not_in: field({required: false, data: mfdocConstruct.constructArray({type: mfdocConstruct.constructOrCombination({types: [number(), string()]})})}),
    gt: field({required: false, data: kNumericValue}),
    gte: field({required: false, data: kNumericValue}),
    lt: field({required: false, data: kNumericValue}),
    lte: field({required: false, data: kNumericValue}),
    between: field({required: false, data: mfdocConstruct.constructArray({type: kNumericValue, min: 2, max: 2})}),
  },
});

export const kObjectSort = mfdocConstruct.constructObject<IObjSort>({
  name: 'ObjectSort',
  fields: {
    field: field({required: true, data: string()}),
    direction: field({required: true, data: mfdocConstruct.constructString({valid: ['asc', 'desc']})}),
  },
});

const kStringNumber = mfdocConstruct.constructOrCombination({
  types: [string(), number()],
});

const kObjRecordQueryItem = mfdocConstruct.constructOrCombination({
  types: [
    mfdocConstruct.constructObject<Extract<IObjRecordQueryItem, {op: 'eq'}>>({name: 'ObjRecordQueryEq', fields: {
      op: field({required: true, data: mfdocConstruct.constructString({valid: ['eq']})}),
      field: field({required: true, data: string()}),
      value: field({required: true, data: mfdocConstruct.constructOrCombination({types: [string(), number(), mfdocConstruct.constructBoolean({})]})}),
    }}),
    mfdocConstruct.constructObject<Extract<IObjRecordQueryItem, {op: 'neq'}>>({name: 'ObjRecordQueryNeq', fields: {
      op: field({required: true, data: mfdocConstruct.constructString({valid: ['neq']})}),
      field: field({required: true, data: string()}),
      value: field({required: true, data: kStringNumber}),
    }}),
    mfdocConstruct.constructObject<Extract<IObjRecordQueryItem, {op: 'gt'}>>({name: 'ObjRecordQueryGt', fields: {
      op: field({required: true, data: mfdocConstruct.constructString({valid: ['gt']})}),
      field: field({required: true, data: string()}),
      value: field({required: true, data: kNumericValue}),
    }}),
    mfdocConstruct.constructObject<Extract<IObjRecordQueryItem, {op: 'gte'}>>({name: 'ObjRecordQueryGte', fields: {
      op: field({required: true, data: mfdocConstruct.constructString({valid: ['gte']})}),
      field: field({required: true, data: string()}),
      value: field({required: true, data: kNumericValue}),
    }}),
    mfdocConstruct.constructObject<Extract<IObjRecordQueryItem, {op: 'lt'}>>({name: 'ObjRecordQueryLt', fields: {
      op: field({required: true, data: mfdocConstruct.constructString({valid: ['lt']})}),
      field: field({required: true, data: string()}),
      value: field({required: true, data: kNumericValue}),
    }}),
    mfdocConstruct.constructObject<Extract<IObjRecordQueryItem, {op: 'lte'}>>({name: 'ObjRecordQueryLte', fields: {
      op: field({required: true, data: mfdocConstruct.constructString({valid: ['lte']})}),
      field: field({required: true, data: string()}),
      value: field({required: true, data: kNumericValue}),
    }}),
    mfdocConstruct.constructObject<Extract<IObjRecordQueryItem, {op: 'like'}>>({name: 'ObjRecordQueryLike', fields: {
      op: field({required: true, data: mfdocConstruct.constructString({valid: ['like']})}),
      field: field({required: true, data: string()}),
      value: field({required: true, data: string()}),
      caseSensitive: field({required: false, data: mfdocConstruct.constructBoolean({})}),
    }}),
    mfdocConstruct.constructObject<Extract<IObjRecordQueryItem, {op: 'in'}>>({name: 'ObjRecordQueryIn', fields: {
      op: field({required: true, data: mfdocConstruct.constructString({valid: ['in']})}),
      field: field({required: true, data: string()}),
      value: field({required: true, data: mfdocConstruct.constructArray<string | number>({type: kStringNumber})}),
    }}),
    mfdocConstruct.constructObject<Extract<IObjRecordQueryItem, {op: 'not_in'}>>({name: 'ObjRecordQueryNotIn', fields: {
      op: field({required: true, data: mfdocConstruct.constructString({valid: ['not_in']})}),
      field: field({required: true, data: string()}),
      value: field({required: true, data: mfdocConstruct.constructArray<string | number>({type: kStringNumber})}),
    }}),
    mfdocConstruct.constructObject<Extract<IObjRecordQueryItem, {op: 'between'}>>({name: 'ObjRecordQueryBetween', fields: {
      op: field({required: true, data: mfdocConstruct.constructString({valid: ['between']})}),
      field: field({required: true, data: string()}),
      value: field({required: true, data: mfdocConstruct.constructArray({type: kNumericValue, min: 2, max: 2})}),
    }}),
    mfdocConstruct.constructObject<Extract<IObjRecordQueryItem, {op: 'exists'}>>({name: 'ObjRecordQueryExists', fields: {
      op: field({required: true, data: mfdocConstruct.constructString({valid: ['exists']})}),
      field: field({required: true, data: string()}),
      value: field({required: true, data: mfdocConstruct.constructBoolean({})}),
    }}),
  ],
});

export const kCallbacksQuery = mfdocConstruct.constructObject<CallbacksQuery>({
  name: 'CallbacksQuery',
  fields: {
    projectId: field({required: true, data: string()}),
    id: field({required: false, data: kStringMetaQuery}),
    createdAt: field({required: false, data: kNumberMetaQuery}),
    updatedAt: field({required: false, data: kNumberMetaQuery}),
    createdBy: field({required: false, data: kStringMetaQuery}),
    updatedBy: field({required: false, data: kStringMetaQuery}),
    idempotencyKey: field({required: false, data: kStringMetaQuery}),
    url: field({required: false, data: kStringMetaQuery}),
    method: field({required: false, data: kStringMetaQuery}),
    requestHeaders: field({required: false, data: mfdocConstruct.constructArray({type: kObjRecordQueryItem})}),
    requestBody: field({required: false, data: mfdocConstruct.constructArray({type: kObjRecordQueryItem})}),
    timeout: field({required: false, data: kNumberMetaQuery}),
    intervalFrom: field({required: false, data: kNumberMetaQuery}),
    intervalMs: field({required: false, data: kNumberMetaQuery}),
    lastExecutedAt: field({required: false, data: kNumberMetaQuery}),
    lastSuccessAt: field({required: false, data: kNumberMetaQuery}),
    lastErrorAt: field({required: false, data: kNumberMetaQuery}),
    name: field({required: false, data: kStringMetaQuery}),
  },
});

export const kCallback = mfdocConstruct.constructObject<ICallback>({
  name: 'Callback',
  fields: {
    id: field({required: true, data: string()}),
    createdAt: field({required: true, data: kDateOrNumber}),
    updatedAt: field({required: true, data: kDateOrNumber}),
    groupId: field({required: true, data: string()}),
    projectId: field({required: true, data: string()}),
    name: field({required: true, data: string()}),
    description: field({required: false, data: nullableString()}),
    createdBy: field({required: true, data: string()}),
    createdByType: field({required: true, data: string()}),
    updatedBy: field({required: true, data: string()}),
    updatedByType: field({required: true, data: string()}),
    url: field({required: true, data: string()}),
    method: field({required: true, data: string()}),
    requestHeaders: field({required: true, data: mfdocConstruct.constructOrCombination({types: [mfdocConstruct.constructObject({name: 'CallbackRequestHeaders'}), mfdocConstruct.constructNull({})]})}),
    requestBody: field({required: true, data: mfdocConstruct.constructOrCombination({types: [string(), mfdocConstruct.constructNull({})]})}),
    lastExecutedAt: field({required: true, data: kDateOrNumberOrNull}),
    lastSuccessAt: field({required: true, data: kDateOrNumberOrNull}),
    lastErrorAt: field({required: true, data: kDateOrNumberOrNull}),
    timeout: field({required: true, data: kDateOrNumberOrNull}),
    requestTimeoutMs: field({required: true, data: number()}),
    intervalFrom: field({required: true, data: kDateOrNumberOrNull}),
    intervalMs: field({required: true, data: mfdocConstruct.constructOrCombination({types: [number(), mfdocConstruct.constructNull({})]})}),
    idempotencyKey: field({required: true, data: mfdocConstruct.constructOrCombination({types: [string(), mfdocConstruct.constructNull({})]})}),
    signingSecret: field({required: false, data: string()}),
    executionCount: field({required: true, data: number()}),
    successCount: field({required: true, data: number()}),
    errorCount: field({required: true, data: number()}),
  },
});

export const kUpdateCallbackFields =
  mfdocConstruct.constructObject<UpdateCallbackFields>({
    name: 'UpdateCallbackFields',
    fields: {
      name: field({required: false, data: string()}),
      description: field({required: false, data: nullableString()}),
      url: field({required: false, data: string()}),
      method: field({required: false, data: mfdocConstruct.constructString({valid: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH']})}),
      requestHeaders: field({required: false, data: mfdocConstruct.constructOrCombination({types: [mfdocConstruct.constructObject({name: 'CallbackRequestHeaders'}), mfdocConstruct.constructNull({})]})}),
      requestBody: field({required: false, data: mfdocConstruct.constructOrCombination({types: [string(), mfdocConstruct.constructNull({})]})}),
      timeout: field({required: false, data: mfdocConstruct.constructOrCombination({types: [string(), mfdocConstruct.constructNull({})]})}),
      requestTimeoutMs: field({required: false, data: number()}),
      intervalFrom: field({required: false, data: mfdocConstruct.constructOrCombination({types: [string(), mfdocConstruct.constructNull({})]})}),
      intervalMs: field({required: false, data: mfdocConstruct.constructOrCombination({types: [number(), mfdocConstruct.constructNull({})]})}),
      rotateSigningSecret: field({required: false, data: mfdocConstruct.constructBoolean({})}),
    },
  });
