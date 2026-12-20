import {
  Badge,
  Box,
  Button,
  Dialog,
  Flex,
  HStack,
  Image,
  Popover,
  Portal,
  SimpleGrid,
  Spinner,
  Stack,
  Text,
  Textarea,
} from '@chakra-ui/react';
import {
  ArrowUp,
  Download,
  ImagePlus,
  Maximize2,
  Pencil,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Square,
  Upload,
  X,
} from 'lucide-react';
import { type ClipboardEvent, type DragEvent, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';

import { formatCount, formError } from '../lib/format';
import type { ModelVendor } from '../lib/model-brands';
import {
  downloadGeneratedImage,
  type GeneratedImage,
  type ImageModelChoice,
  type ImageOperation,
  type ImageTurn,
  MAX_IMAGE_SOURCES,
  type PlaygroundChannel,
  playgroundImageSession,
  resolveImageSelection,
} from '../lib/playground';
import { brandColor, brandHoverColor } from '../lib/theme';
import { IconButton } from './icon-button';
import { PlaygroundSelector } from './playground-selector';
import { ErrorText, Loading } from './ui';
import { ViewSwitch } from './view-switch';

const countOptions = [
  { value: '1', label: '1 张' },
  { value: '2', label: '2 张' },
  { value: '4', label: '4 张' },
] as const;

const sizeOptions = [
  { value: '', label: '默认' },
  { value: '1024x1024', label: '1024×1024' },
  { value: '1536x1024', label: '1536×1024' },
  { value: '1024x1536', label: '1024×1536' },
] as const;

const qualityOptions = [
  { value: '', label: '默认' },
  { value: 'low', label: '低' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高' },
] as const;

const qualityLabels: Record<string, string> = {
  low: '低质量',
  medium: '中质量',
  high: '高质量',
};

type PreviewItem = {
  src: string;
  title: string;
  subtitle?: string;
  generated?: GeneratedImage;
};

export function PlaygroundImage({
  userId,
  channels,
  vendors,
  loadingOptions,
  optionsError,
  refreshing,
  onRefresh,
  generateChoice,
  editChoice,
  onSelectGenerate,
  onSelectEdit,
}: {
  userId: string;
  channels: PlaygroundChannel[];
  vendors?: ReadonlyMap<string, ModelVendor | undefined>;
  loadingOptions: boolean;
  optionsError: unknown;
  refreshing: boolean;
  onRefresh: () => void;
  generateChoice?: ImageModelChoice;
  editChoice?: ImageModelChoice;
  onSelectGenerate: (choice: ImageModelChoice) => void;
  onSelectEdit: (choice: ImageModelChoice) => void;
}) {
  const session = playgroundImageSession(userId);
  const { turns, draftSources, busy } = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const [input, setInput] = useState('');
  const [n, setN] = useState(1);
  const [size, setSize] = useState('');
  const [quality, setQuality] = useState('');
  const [uploadError, setUploadError] = useState<string>();
  const [dragging, setDragging] = useState(false);
  const [preview, setPreview] = useState<PreviewItem>();
  const scrollArea = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
  const followOutput = useRef(true);
  const [composerHeight, setComposerHeight] = useState(0);

  const operation: ImageOperation = draftSources.length > 0 ? 'edit' : 'generate';
  const generateSelection = resolveImageSelection(channels, generateChoice, 'generate');
  const editSelection = resolveImageSelection(channels, editChoice, 'edit', {
    preferredChannelId: generateSelection?.channel.id,
    fallback: generateSelection,
  });
  const activeSelection = operation === 'edit' ? editSelection : generateSelection;
  const selectedChannel = activeSelection?.channel;
  const selectedModel = activeSelection?.model;
  const ready = Boolean(selectedChannel && selectedModel && !optionsError);

  useLayoutEffect(() => {
    const element = composer.current;
    if (!element) return;
    const measure = () => setComposerHeight(Math.ceil(element.getBoundingClientRect().height));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (turns.length && composerHeight && followOutput.current && scrollArea.current)
      scrollArea.current.scrollTop = scrollArea.current.scrollHeight;
  }, [turns, composerHeight]);

  const attachFiles = (files: readonly File[]) => {
    if (!files.length) return;
    const error = session.addFiles(files);
    setUploadError(error);
    if (!error) textareaRef.current?.focus();
  };

  const startEditingImage = (image: GeneratedImage) => {
    if (busy) return;
    setUploadError(undefined);
    session.setSourceFromGenerated(image);
    setPreview(undefined);
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const submit = () => {
    const prompt = input.trim();
    if (!prompt || !selectedChannel || !selectedModel || busy || optionsError) return;
    followOutput.current = true;
    setUploadError(undefined);
    setInput('');
    void session.submit({
      channel: selectedChannel,
      model: selectedModel,
      prompt,
      n,
      size: size || undefined,
      quality: quality || undefined,
      consumeDraft: true,
    });
  };

  const retryTurn = (turn: ImageTurn) => {
    if (busy || optionsError) return;
    const selection = turn.operation === 'edit' ? editSelection : generateSelection;
    if (!selection) return;
    followOutput.current = true;
    setUploadError(undefined);
    void session.submit({
      channel: selection.channel,
      model: selection.model,
      prompt: turn.prompt,
      n: turn.n,
      size: turn.size,
      quality: turn.quality,
      sources: turn.sources,
    });
  };

  const hasDraggedFiles = (event: DragEvent) => Array.from(event.dataTransfer.types).includes('Files');

  const handleDragEnter = (event: DragEvent) => {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    dragDepth.current += 1;
    setDragging(true);
  };

  const handleDragOver = (event: DragEvent) => {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (event: DragEvent) => {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragging(false);
  };

  const handleDrop = (event: DragEvent) => {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    if (busy) return;
    attachFiles(Array.from(event.dataTransfer.files));
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    if (busy) return;
    const files = Array.from(event.clipboardData.files).filter((file) => file.type.startsWith('image/'));
    if (!files.length) return;
    if (!event.clipboardData.getData('text/plain')) event.preventDefault();
    attachFiles(files);
  };

  const activeParams = [
    n > 1 ? `${n} 张` : undefined,
    size ? size.replace('x', '×') : undefined,
    quality ? qualityLabels[quality] : undefined,
  ].filter(Boolean);

  return (
    <Box
      position="relative"
      flex="1"
      minH="0"
      isolation="isolate"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <input
        ref={fileInput}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        multiple
        hidden
        onChange={(event) => {
          const files = event.currentTarget.files ? Array.from(event.currentTarget.files) : [];
          event.currentTarget.value = '';
          attachFiles(files);
        }}
      />

      {dragging && (
        <Flex
          position="absolute"
          inset="3"
          zIndex="10"
          direction="column"
          align="center"
          justify="center"
          gap="2"
          bg={{ base: 'rgba(255, 255, 255, 0.94)', _dark: 'rgba(15, 15, 17, 0.94)' }}
          borderWidth="2px"
          borderStyle="dashed"
          borderColor={brandColor}
          borderRadius="2xl"
          pointerEvents="none"
          textAlign="center"
          px="6"
        >
          <Flex w="12" h="12" align="center" justify="center" borderRadius="full" bg="bg.muted" color={brandColor}>
            <Upload size={22} aria-hidden="true" />
          </Flex>
          <Text fontSize="md" fontWeight="600" color="fg">
            松开以添加图片进行编辑
          </Text>
          <Text fontSize="xs" color="fg.muted">
            支持 PNG、JPEG、WebP、GIF，单次最多 {MAX_IMAGE_SOURCES} 张，总大小不超过 24 MB
          </Text>
        </Flex>
      )}

      <Box
        ref={scrollArea}
        position="absolute"
        inset="0"
        overflowY="auto"
        overscrollBehavior="contain"
        scrollPaddingBottom={`${composerHeight + 24}px`}
        role="log"
        aria-label="生图记录"
        aria-live="polite"
        onScroll={(event) => {
          const area = event.currentTarget;
          followOutput.current = area.scrollHeight - area.scrollTop - area.clientHeight < 80;
        }}
      >
        <Flex direction="column" minH="full" px={{ base: 4, md: 8 }} pb={`${composerHeight + 24}px`}>
          {loadingOptions ? (
            <Loading />
          ) : !turns.length ? (
            <Flex flex="1" direction="column" align="center" justify="center" gap="4" px="4" py="8" textAlign="center">
              <Text color="fg.muted" fontSize="sm">
                {ready
                  ? '输入描述生成图片，或上传、拖放图片进行编辑'
                  : !optionsError && !channels.length
                    ? '当前账号暂无可用的生图模型，请联系管理员开通渠道'
                    : '请先选择渠道和模型'}
              </Text>
              {ready && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  borderRadius="full"
                  disabled={busy}
                  onClick={() => fileInput.current?.click()}
                >
                  <Upload size={14} aria-hidden="true" />
                  上传图片编辑
                </Button>
              )}
            </Flex>
          ) : (
            <Stack gap="8" w="full" maxW="800px" mx="auto" px={{ base: 1, md: 4 }} pt="4">
              {turns.map((turn) => (
                <Stack key={turn.id} gap="4">
                  <Stack gap="2" align="end" minW="0">
                    <Box bg="bg.muted" px="5" py="3" borderRadius="2xl" maxW="85%">
                      <Stack gap="2.5">
                        {turn.sources.length > 0 && (
                          <HStack gap="2" flexWrap="wrap">
                            {turn.sources.map((source) => (
                              <Button
                                key={source.id}
                                type="button"
                                variant="plain"
                                p="0"
                                h="auto"
                                minW="0"
                                borderRadius="lg"
                                overflow="hidden"
                                borderWidth="1px"
                                borderColor="border"
                                bg="bg.panel"
                                cursor="zoom-in"
                                _hover={{ borderColor: 'border.emphasized' }}
                                _focusVisible={{ outline: `2px solid ${brandColor}`, outlineOffset: '2px' }}
                                aria-label={`查看原图 ${source.name}`}
                                onClick={() =>
                                  setPreview({ src: source.src, title: source.name, subtitle: '编辑原图' })
                                }
                              >
                                <Image src={source.src} alt={source.name} w="56px" h="56px" objectFit="cover" />
                              </Button>
                            ))}
                          </HStack>
                        )}
                        <Text whiteSpace="pre-wrap" overflowWrap="anywhere" fontSize="sm" lineHeight="1.8">
                          {turn.prompt}
                        </Text>
                      </Stack>
                    </Box>
                  </Stack>

                  <Stack gap="2.5" align="start" minW="0">
                    <HStack gap="2" flexWrap="wrap">
                      <Text fontSize="xs" color="fg.muted" fontWeight="500" overflowWrap="anywhere">
                        {turn.modelName}
                      </Text>
                      <Badge size="xs" variant="subtle" colorPalette="gray">
                        {turn.operation === 'edit' ? '编辑' : '生成'}
                      </Badge>
                      {turn.size && (
                        <Badge size="xs" variant="outline" colorPalette="gray">
                          {turn.size.replace('x', '×')}
                        </Badge>
                      )}
                      {turn.quality && (
                        <Badge size="xs" variant="outline" colorPalette="gray">
                          {qualityLabels[turn.quality] ?? turn.quality}
                        </Badge>
                      )}
                    </HStack>

                    {turn.status === 'pending' ? (
                      <Flex
                        w={{ base: 'full', sm: '280px' }}
                        h="220px"
                        bg="bg.subtle"
                        borderWidth="1px"
                        borderColor="border"
                        borderRadius="xl"
                        direction="column"
                        align="center"
                        justify="center"
                        gap="2.5"
                        role="status"
                      >
                        <Spinner size="sm" color="fg.muted" />
                        <Text fontSize="xs" color="fg.muted">
                          {turn.operation === 'edit' ? '正在编辑图片…' : '正在生成图片…'}
                        </Text>
                      </Flex>
                    ) : turn.status === 'error' ? (
                      <ErrorText>{turn.error}</ErrorText>
                    ) : (
                      <Stack gap="2.5" w="full">
                        <SimpleGrid
                          columns={{ base: 1, sm: turn.images.length > 1 ? 2 : 1 }}
                          gap="3"
                          w="full"
                          maxW={turn.images.length > 1 ? '680px' : '440px'}
                        >
                          {turn.images.map((image, imageIndex) => (
                            <Box
                              key={image.id}
                              borderWidth="1px"
                              borderColor="border"
                              borderRadius="xl"
                              overflow="hidden"
                              bg="bg.subtle"
                            >
                              <Button
                                type="button"
                                variant="plain"
                                display="block"
                                p="0"
                                h="auto"
                                minW="0"
                                w="full"
                                borderRadius="none"
                                cursor="zoom-in"
                                bg="bg.subtle"
                                _focusVisible={{ outline: `2px solid ${brandColor}`, outlineOffset: '-2px' }}
                                aria-label={`放大查看图片 ${imageIndex + 1}`}
                                onClick={() =>
                                  setPreview({
                                    src: image.src,
                                    title: turn.modelName,
                                    subtitle: image.revisedPrompt ?? turn.prompt,
                                    generated: image,
                                  })
                                }
                              >
                                <Image
                                  src={image.src}
                                  alt={image.revisedPrompt ?? turn.prompt}
                                  w="full"
                                  maxH={turn.images.length > 1 ? '340px' : '480px'}
                                  objectFit="contain"
                                />
                              </Button>
                              <HStack
                                justify="space-between"
                                bg="bg.panel"
                                borderTopWidth="1px"
                                borderColor="border.muted"
                                px="3"
                                py="1.5"
                                gap="2"
                              >
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="ghost"
                                  color="fg.muted"
                                  disabled={busy}
                                  onClick={() => startEditingImage(image)}
                                >
                                  <Pencil size={13} aria-hidden="true" />
                                  继续编辑
                                </Button>
                                <HStack gap="1">
                                  <IconButton
                                    variant="ghost"
                                    size="xs"
                                    color="fg.muted"
                                    aria-label="查看大图"
                                    onClick={() =>
                                      setPreview({
                                        src: image.src,
                                        title: turn.modelName,
                                        subtitle: image.revisedPrompt ?? turn.prompt,
                                        generated: image,
                                      })
                                    }
                                  >
                                    <Maximize2 size={13} aria-hidden="true" />
                                  </IconButton>
                                  <IconButton
                                    variant="ghost"
                                    size="xs"
                                    color="fg.muted"
                                    aria-label="下载图片"
                                    onClick={() => void downloadGeneratedImage(image)}
                                  >
                                    <Download size={13} aria-hidden="true" />
                                  </IconButton>
                                </HStack>
                              </HStack>
                            </Box>
                          ))}
                        </SimpleGrid>
                        {turn.images.length === 1 &&
                          turn.images[0].revisedPrompt &&
                          turn.images[0].revisedPrompt !== turn.prompt && (
                            <Text fontSize="xs" color="fg.muted" maxW="680px">
                              修订提示词：{turn.images[0].revisedPrompt}
                            </Text>
                          )}
                      </Stack>
                    )}

                    {turn.status !== 'pending' && (
                      <HStack maxW="full" gap="2">
                        {turn.usage && (
                          <Flex
                            as="dl"
                            aria-label="生成用量"
                            wrap="wrap"
                            columnGap="3"
                            rowGap="1"
                            fontSize="xs"
                            color="fg.muted"
                          >
                            <HStack gap="1">
                              <Box as="dt">出图</Box>
                              <Box as="dd" fontVariantNumeric="tabular-nums">
                                {formatCount(turn.usage.generatedImages)} 张
                              </Box>
                            </HStack>
                            {turn.usage.inputTokens != null && (
                              <HStack gap="1">
                                <Box as="dt">I</Box>
                                <Box as="dd" fontVariantNumeric="tabular-nums">
                                  {formatCount(turn.usage.inputTokens)}
                                </Box>
                              </HStack>
                            )}
                            {turn.usage.outputTokens != null && (
                              <HStack gap="1">
                                <Box as="dt">O</Box>
                                <Box as="dd" fontVariantNumeric="tabular-nums">
                                  {formatCount(turn.usage.outputTokens)}
                                </Box>
                              </HStack>
                            )}
                          </Flex>
                        )}
                        <IconButton
                          variant="ghost"
                          size="xs"
                          color="fg.muted"
                          aria-label={turn.operation === 'edit' ? '重新编辑' : '重新生成'}
                          disabled={busy || !ready}
                          onClick={() => retryTurn(turn)}
                        >
                          <RotateCcw size={14} aria-hidden="true" />
                        </IconButton>
                      </HStack>
                    )}
                  </Stack>
                </Stack>
              ))}
            </Stack>
          )}
        </Flex>
      </Box>

      <Stack
        ref={composer}
        gap="3"
        w="full"
        maxW="880px"
        mx="auto"
        position="absolute"
        bottom="0"
        insetX="0"
        zIndex="1"
        pointerEvents="none"
        px={{ base: 3, md: 5 }}
        pb="max(12px, env(safe-area-inset-bottom, 0px))"
        maxH="100%"
        overflowY="auto"
      >
        {(Boolean(optionsError) || uploadError || (!loadingOptions && !channels.length)) && (
          <Box overflowWrap="anywhere" bg="bg.panel" borderRadius="lg" p="3" pointerEvents="auto">
            <ErrorText>{formError(optionsError)?.message ?? uploadError}</ErrorText>
            {!loadingOptions && !optionsError && !channels.length && (
              <Text fontSize="sm" color="fg.muted">
                当前账号暂无可用的生图模型，请联系管理员开通渠道。
              </Text>
            )}
          </Box>
        )}
        <Box
          bg="bg.panel"
          pointerEvents="auto"
          flexShrink="0"
          borderWidth="1px"
          borderColor="border"
          borderRadius="24px"
          boxShadow="0 4px 24px rgba(0, 0, 0, 0.06)"
          p={{ base: 3, md: 4 }}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <Stack gap="2">
              {draftSources.length > 0 && (
                <Stack gap="2" pb="2.5" borderBottomWidth="1px" borderColor="border.muted">
                  <HStack justify="space-between" gap="2">
                    <HStack gap="2">
                      <Badge size="xs" variant="subtle" colorPalette="purple">
                        编辑模式
                      </Badge>
                      <Text fontSize="xs" color="fg.muted">
                        已选 {draftSources.length} 张原图
                      </Text>
                    </HStack>
                    <Button
                      type="button"
                      size="2xs"
                      variant="ghost"
                      color="fg.muted"
                      disabled={busy}
                      onClick={() => {
                        setUploadError(undefined);
                        session.clearDraftSources();
                      }}
                    >
                      退出编辑
                    </Button>
                  </HStack>
                  <HStack gap="2" flexWrap="wrap">
                    {draftSources.map((source) => (
                      <Box key={source.id} position="relative" flexShrink="0">
                        <Button
                          type="button"
                          variant="plain"
                          display="block"
                          p="0"
                          h="auto"
                          minW="0"
                          borderRadius="lg"
                          overflow="hidden"
                          borderWidth="1px"
                          borderColor="border"
                          bg="bg.subtle"
                          cursor="zoom-in"
                          _focusVisible={{ outline: `2px solid ${brandColor}`, outlineOffset: '2px' }}
                          aria-label={`预览待编辑图片 ${source.name}`}
                          onClick={() => setPreview({ src: source.src, title: source.name, subtitle: '待编辑图片' })}
                        >
                          <Image src={source.src} alt={source.name} w="56px" h="56px" objectFit="cover" />
                        </Button>
                        <IconButton
                          variant="solid"
                          size="2xs"
                          bg="bg.inverted"
                          color="fg.inverted"
                          _hover={{ opacity: 0.85 }}
                          borderRadius="full"
                          minW="18px"
                          h="18px"
                          position="absolute"
                          top="-6px"
                          right="-6px"
                          aria-label={`移除 ${source.name}`}
                          disabled={busy}
                          onClick={() => {
                            setUploadError(undefined);
                            session.removeDraftSource(source.id);
                          }}
                        >
                          <X size={11} aria-hidden="true" />
                        </IconButton>
                      </Box>
                    ))}
                    {draftSources.length < MAX_IMAGE_SOURCES && (
                      <Button
                        type="button"
                        variant="outline"
                        borderStyle="dashed"
                        borderColor="border.emphasized"
                        color="fg.muted"
                        w="56px"
                        h="56px"
                        p="0"
                        borderRadius="lg"
                        aria-label="继续添加参考图"
                        title="继续添加参考图"
                        disabled={busy}
                        onClick={() => fileInput.current?.click()}
                      >
                        <Plus size={16} aria-hidden="true" />
                      </Button>
                    )}
                  </HStack>
                </Stack>
              )}

              <Textarea
                ref={textareaRef}
                id="playground-image-input"
                aria-label={operation === 'edit' ? '编辑指令' : '图片描述'}
                value={input}
                onChange={(event) => setInput(event.target.value)}
                onPaste={handlePaste}
                placeholder={operation === 'edit' ? '描述想要对图片进行的修改…' : '描述想要生成的图片…'}
                disabled={!ready || busy}
                rows={1}
                minW="0"
                minH="40px"
                maxH="min(160px, 25dvh)"
                resize="none"
                autoresize
                border="none"
                px="1"
                py="2"
                borderRadius="md"
                focusRingColor={brandColor}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    submit();
                  }
                }}
              />

              <HStack gap="1" minW="0">
                <IconButton
                  variant="ghost"
                  size="sm"
                  borderRadius="full"
                  color="fg.muted"
                  aria-label="上传图片进行编辑"
                  title="上传图片进行编辑"
                  disabled={busy || loadingOptions || draftSources.length >= MAX_IMAGE_SOURCES}
                  onClick={() => fileInput.current?.click()}
                >
                  <ImagePlus size={16} aria-hidden="true" />
                </IconButton>

                <PlaygroundSelector
                  channels={channels}
                  vendors={vendors}
                  selectedChannel={selectedChannel}
                  selectedModel={selectedModel}
                  disabled={busy || loadingOptions}
                  refreshing={refreshing}
                  onRefresh={onRefresh}
                  onSelect={(channel, model) => {
                    const choice = { channelId: channel.id, modelId: model.id };
                    if (operation === 'edit') onSelectEdit(choice);
                    else onSelectGenerate(choice);
                  }}
                />

                <Popover.Root positioning={{ placement: 'top-start', strategy: 'fixed', gutter: 12 }}>
                  <Popover.Trigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      borderRadius="full"
                      color={activeParams.length ? 'fg' : 'fg.muted'}
                      flexShrink="1"
                      minW="0"
                      disabled={busy || loadingOptions}
                      aria-label="生图参数"
                      title="生图参数"
                    >
                      <SlidersHorizontal size={14} aria-hidden="true" style={{ flexShrink: 0 }} />
                      <Text truncate>{activeParams.length ? activeParams.join(' · ') : '参数'}</Text>
                    </Button>
                  </Popover.Trigger>
                  <Portal>
                    <Popover.Positioner>
                      <Popover.Content
                        w="min(320px, calc(100vw - 24px))"
                        borderRadius="2xl"
                        bg="bg.panel"
                        borderColor="border"
                        boxShadow="0 8px 32px rgba(0, 0, 0, 0.12)"
                        p="4"
                        pointerEvents="auto"
                      >
                        <Stack gap="4">
                          <Stack gap="1.5">
                            <Text fontSize="xs" fontWeight="500" color="fg.muted">
                              生成数量
                            </Text>
                            <ViewSwitch
                              label="生成数量"
                              items={countOptions}
                              value={String(n) as '1' | '2' | '4'}
                              onChange={(value) => setN(Number(value))}
                            />
                          </Stack>
                          <Stack gap="1.5">
                            <Text fontSize="xs" fontWeight="500" color="fg.muted">
                              尺寸
                            </Text>
                            <Flex gap="1.5" wrap="wrap">
                              {sizeOptions.map((option) => (
                                <Button
                                  key={option.value || 'default'}
                                  type="button"
                                  size="xs"
                                  borderRadius="full"
                                  variant={size === option.value ? 'solid' : 'outline'}
                                  bg={size === option.value ? 'bg.inverted' : undefined}
                                  color={size === option.value ? 'fg.inverted' : 'fg.muted'}
                                  onClick={() => setSize(option.value)}
                                >
                                  {option.label}
                                </Button>
                              ))}
                            </Flex>
                          </Stack>
                          <Stack gap="1.5">
                            <Text fontSize="xs" fontWeight="500" color="fg.muted">
                              质量
                            </Text>
                            <ViewSwitch
                              label="图像质量"
                              items={qualityOptions}
                              value={quality as '' | 'low' | 'medium' | 'high'}
                              onChange={setQuality}
                            />
                          </Stack>
                        </Stack>
                      </Popover.Content>
                    </Popover.Positioner>
                  </Portal>
                </Popover.Root>

                <Box flex="1" />
                {busy ? (
                  <IconButton
                    type="button"
                    variant="outline"
                    size="sm"
                    borderRadius="full"
                    aria-label="停止生成"
                    title="停止生成"
                    onClick={() => session.stop()}
                  >
                    <Square size={14} aria-hidden="true" />
                  </IconButton>
                ) : (
                  <IconButton
                    type="submit"
                    bg={brandColor}
                    color="white"
                    borderRadius="full"
                    _hover={{ bg: brandHoverColor }}
                    size="sm"
                    px="0"
                    minW="36px"
                    aria-label={operation === 'edit' ? '编辑图片' : '生成图片'}
                    title={operation === 'edit' ? '编辑图片' : '生成图片'}
                    disabled={!ready || !input.trim()}
                  >
                    <ArrowUp size={18} aria-hidden="true" />
                  </IconButton>
                )}
              </HStack>
            </Stack>
          </form>
        </Box>
        <Text
          fontSize="xs"
          color="fg.muted"
          textAlign="center"
          px="2"
          bg="bg.panel"
          borderRadius="md"
          alignSelf="center"
          pointerEvents="auto"
        >
          Enter 发送，Shift + Enter 换行，支持拖放或粘贴图片编辑
        </Text>
      </Stack>

      <Dialog.Root
        open={Boolean(preview)}
        onOpenChange={(event) => {
          if (!event.open) setPreview(undefined);
        }}
        placement="center"
        size="xl"
      >
        <Portal>
          <Dialog.Backdrop />
          <Dialog.Positioner>
            <Dialog.Content mx="4" maxH="calc(100dvh - 32px)" borderRadius="2xl">
              <Dialog.Header>
                <Dialog.Title fontSize="md">{preview?.title}</Dialog.Title>
              </Dialog.Header>
              <Dialog.Body>
                {preview && (
                  <Stack gap="3">
                    <Flex justify="center" bg="bg.subtle" borderRadius="xl" p="2" overflow="hidden">
                      <Image
                        src={preview.src}
                        alt={preview.subtitle ?? preview.title}
                        maxH="70dvh"
                        objectFit="contain"
                      />
                    </Flex>
                    {preview.subtitle && (
                      <Text fontSize="xs" color="fg.muted" whiteSpace="pre-wrap">
                        {preview.subtitle}
                      </Text>
                    )}
                  </Stack>
                )}
              </Dialog.Body>
              <Dialog.Footer>
                {preview?.generated &&
                  (() => {
                    const generated = preview.generated;
                    return (
                      <>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          borderRadius="full"
                          onClick={() => void downloadGeneratedImage(generated)}
                        >
                          <Download size={14} aria-hidden="true" />
                          下载
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          bg={brandColor}
                          color="white"
                          borderRadius="full"
                          _hover={{ bg: brandHoverColor }}
                          disabled={busy}
                          onClick={() => startEditingImage(generated)}
                        >
                          <Pencil size={14} aria-hidden="true" />
                          继续编辑
                        </Button>
                      </>
                    );
                  })()}
              </Dialog.Footer>
              <Dialog.CloseTrigger asChild>
                <IconButton aria-label="关闭" variant="ghost" size="sm" position="absolute" right="3" top="3">
                  <X size={16} aria-hidden="true" />
                </IconButton>
              </Dialog.CloseTrigger>
            </Dialog.Content>
          </Dialog.Positioner>
        </Portal>
      </Dialog.Root>
    </Box>
  );
}
