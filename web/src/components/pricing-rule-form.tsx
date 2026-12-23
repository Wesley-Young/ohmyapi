import { Box, Button, Checkbox, Grid, HStack, Stack, Text } from '@chakra-ui/react';
import { useState } from 'react';

import { dayNames, kinds, minuteText, minuteValue, type Rule, type SearchDefaults } from '../lib/pricing';
import { SelectField } from './fields';
import { ErrorText, FormDialog, FormInput, PrimaryButton } from './ui';

export function RuleForm({
  initial,
  byImage,
  searchDefaults,
  save,
  close,
  busy,
  error,
}: {
  initial: Rule;
  byImage: boolean;
  searchDefaults: SearchDefaults;
  save: (r: Rule) => void;
  close: () => void;
  busy: boolean;
  error?: string;
}) {
  const [rule, setRule] = useState(initial);
  const [endText, setEndText] = useState(minuteText(initial.endMinute));
  const [localError, setLocalError] = useState<string>();
  const context = ['context', 'combined'].includes(rule.kind);
  const time = ['time', 'combined'].includes(rule.kind);
  const set = <K extends keyof Rule>(key: K, value: Rule[K]) => setRule((r) => ({ ...r, [key]: value }));
  return (
    <FormDialog open title="定价规则" onClose={close} busy={busy}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (time && !/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/.test(endText))
            return setLocalError('结束时间格式需为 HH:mm');
          setLocalError(undefined);
          save({
            ...rule,
            contextMin: context ? rule.contextMin : null,
            contextMax: context ? rule.contextMax : null,
            weekdaysMask: time ? rule.weekdaysMask : null,
            startMinute: time ? rule.startMinute : null,
            endMinute: time ? minuteValue(endText) : null,
          });
        }}
      >
        <Stack gap="5">
          <FormInput
            label="名称"
            value={rule.label}
            onChange={(e) => set('label', e.target.value)}
            required
            maxLength={64}
          />
          <SelectField
            label="条件类型"
            value={rule.kind}
            options={Object.entries(kinds)
              .filter(([id]) => !byImage || id === 'default' || id === 'time')
              .map(([id, name]) => ({ id, name }))}
            onChange={(v) => {
              if (!v) return;
              const kind = v as Rule['kind'];
              if (['time', 'combined'].includes(kind)) setEndText(minuteText(rule.endMinute ?? 1440));
              setRule((r) => ({
                ...r,
                kind,
                contextMin: ['context', 'combined'].includes(kind) ? (r.contextMin ?? '0') : null,
                contextMax: ['context', 'combined'].includes(kind) ? r.contextMax : null,
                weekdaysMask: ['time', 'combined'].includes(kind) ? (r.weekdaysMask ?? 127) : null,
                startMinute: ['time', 'combined'].includes(kind) ? (r.startMinute ?? 0) : null,
                endMinute: ['time', 'combined'].includes(kind) ? (r.endMinute ?? 1440) : null,
              }));
            }}
          />
          {context && (
            <Grid templateColumns={{ base: '1fr', sm: '1fr 1fr' }} gap="4">
              <FormInput
                label="最小上下文（含）"
                inputMode="numeric"
                value={rule.contextMin ?? ''}
                required
                onChange={(e) => set('contextMin', e.target.value)}
              />
              <FormInput
                label="最大上下文（不含）"
                inputMode="numeric"
                value={rule.contextMax ?? ''}
                placeholder="无上限"
                onChange={(e) => set('contextMax', e.target.value || null)}
              />
            </Grid>
          )}
          {time && (
            <>
              <Box as="fieldset">
                <Text as="legend" fontSize="sm" fontWeight="500" mb="2">
                  星期
                </Text>
                <HStack flexWrap="wrap">
                  {dayNames.map((d, i) => (
                    <Checkbox.Root
                      key={d}
                      checked={Boolean((rule.weekdaysMask ?? 0) & (1 << i))}
                      onCheckedChange={(e) =>
                        set(
                          'weekdaysMask',
                          e.checked ? (rule.weekdaysMask ?? 0) | (1 << i) : (rule.weekdaysMask ?? 0) & ~(1 << i),
                        )
                      }
                    >
                      <Checkbox.HiddenInput />
                      <Checkbox.Control />
                      <Checkbox.Label>周{d}</Checkbox.Label>
                    </Checkbox.Root>
                  ))}
                </HStack>
              </Box>
              <Grid templateColumns="1fr 1fr" gap="4">
                <FormInput
                  label="开始时间"
                  type="time"
                  required
                  value={minuteText(rule.startMinute)}
                  onChange={(e) => set('startMinute', minuteValue(e.target.value))}
                />
                <FormInput
                  label="结束时间"
                  value={endText}
                  onChange={(e) => {
                    setEndText(e.target.value);
                    setLocalError(undefined);
                  }}
                  required
                  placeholder="24:00"
                />
              </Grid>
              <Text fontSize="xs" color="fg.muted">
                上海时间，结束早于开始视为跨日（按起始日计）
              </Text>
            </>
          )}
          <Grid templateColumns={{ base: '1fr', sm: '1fr 1fr' }} gap="4">
            {(byImage
              ? ([['imagePrice', '单价 / 张']] as const)
              : ([
                  ['inputPrice', '输入 / 百万'],
                  ['outputPrice', '输出 / 百万'],
                  ['cacheReadPrice', '缓存读 / 百万'],
                  ['cacheWritePrice', '缓存写 / 百万'],
                  ['webSearchPrice', 'Web Search / 千次'],
                  ['webSearchPreviewPrice', 'Web Search Preview / 千次'],
                ] as const)
            ).map(([key, label]) => (
              <FormInput
                key={key}
                label={label}
                inputMode="decimal"
                required={byImage || key === 'inputPrice' || key === 'outputPrice'}
                value={rule[key] ?? ''}
                placeholder={
                  key === 'webSearchPrice' || key === 'webSearchPreviewPrice'
                    ? searchDefaults[key]
                      ? `默认 ${searchDefaults[key]}`
                      : undefined
                    : undefined
                }
                onChange={(e) =>
                  set(key, e.target.value || (key === 'inputPrice' || key === 'outputPrice' ? '' : null))
                }
              />
            ))}
          </Grid>
          <ErrorText>{localError ?? error}</ErrorText>
          <HStack>
            <PrimaryButton type="submit" loading={busy}>
              保存
            </PrimaryButton>
            <Button variant="ghost" disabled={busy} onClick={close}>
              取消
            </Button>
          </HStack>
        </Stack>
      </form>
    </FormDialog>
  );
}
