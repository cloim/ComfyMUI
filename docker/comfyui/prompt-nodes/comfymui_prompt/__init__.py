import math

import torch

import comfy.model_management as model_management
import comfy.sd
import comfy.utils
import folder_paths
from comfy_api.latest import ComfyExtension, io
from comfy_extras.nodes_textgen import TextGenerate
from nodes import CLIPLoader

# Qwen-VL reads a photo at its own size up to about 12.8MP. A 4MP photo becomes thousands
# of vision tokens and can take minutes on an 8GB GPU before the first word, while about
# one megapixel is plenty for describing the scene.
MAX_IMAGE_PIXELS = 1024 * 1024


def shrink_image(image):
    if not isinstance(image, torch.Tensor) or image.ndim != 4:
        return image
    height, width = image.shape[1], image.shape[2]
    if height * width <= MAX_IMAGE_PIXELS:
        return image
    scale = math.sqrt(MAX_IMAGE_PIXELS / (height * width))
    w, h = max(32, round(width * scale)), max(32, round(height * scale))
    resized = comfy.utils.common_upscale(image.movedim(-1, 1), w, h, "area", "disabled")
    return resized.movedim(1, -1)


class ComfyMUIGPUTextGenerate(TextGenerate):
    @classmethod
    def define_schema(cls):
        text_schema = super().define_schema()
        loader_inputs = CLIPLoader.INPUT_TYPES()["required"]
        return io.Schema(
            node_id="ComfyMUIGPUTextGenerate",
            display_name="ComfyMUI GPU Prompt Writer",
            category=text_schema.category,
            inputs=[
                io.Combo.Input("clip_name", options=loader_inputs["clip_name"][0]),
                io.Combo.Input("type", options=loader_inputs["type"][0]),
                *[item for item in text_schema.inputs if item.id != "clip"],
            ],
            outputs=text_schema.outputs,
        )

    @classmethod
    def execute(cls, clip_name, type, **inputs):
        device = model_management.get_torch_device()
        if device.type == "cpu":
            raise RuntimeError("프롬프트 작성에는 GPU가 필요해요. ComfyUI의 GPU 설정을 확인해 주세요.")

        if inputs.get("image") is not None:
            inputs["image"] = shrink_image(inputs["image"])
        if inputs.get("images"):
            inputs["images"] = {k: shrink_image(v) for k, v in inputs["images"].items()}

        # The first token is the first point where TextGenerate itself notices a cancel.
        model_management.throw_exception_if_processing_interrupted()
        cpu = torch.device("cpu")
        clip = comfy.sd.load_clip(
            ckpt_paths=[folder_paths.get_full_path_or_raise("text_encoders", clip_name)],
            embedding_directory=folder_paths.get_folder_paths("embeddings"),
            clip_type=comfy.sd.CLIPType[type.upper()],
            model_options={"load_device": device, "offload_device": cpu, "initial_device": cpu},
        )
        patcher = clip.patcher
        if patcher.load_device != device:
            raise RuntimeError("선택한 텍스트 인코더를 GPU에 올릴 수 없어요.")

        # Return only text so ComfyUI does not cache the encoder as a node output.
        try:
            model_management.throw_exception_if_processing_interrupted()
            return super().execute(clip=clip, **inputs)
        finally:
            if patcher in model_management.loaded_models():
                model_management.unload_model_and_clones(patcher)
            else:
                # A failed GPU load can leave weights allocated before ComfyUI registers the model.
                patcher.detach()
                model_management.soft_empty_cache()


class ComfyMUIPromptExtension(ComfyExtension):
    async def get_node_list(self):
        return [ComfyMUIGPUTextGenerate]


async def comfy_entrypoint():
    return ComfyMUIPromptExtension()
