import logging
from fastapi import FastAPI, File, Form, UploadFile, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from typing import Optional
from .models.schemas import (
    AnalysisResponse,
    OCRProcessPathRequest,
    OCRSinglePathRequest,
    ReuseFingerprintPathRequest,
    ReuseComparePathsRequest,
)
from .pipeline.processor import DocumentProcessor
from .ocr.factory import OCRFactory
from .verification.ocr_pipeline import Phase71OCRPipeline
from .verification.reuse_detector import (
    compare_image_regions,
    compute_image_fingerprint,
)

logger = logging.getLogger("securelab.ai_service")

ALLOWED_IMAGE_MIMES = {"image/jpeg", "image/jpg", "image/png", "image/webp"}
MAX_IMAGE_BYTES = 15 * 1024 * 1024

app = FastAPI(
    title="SecureLab AI Document Intelligence Service",
    description="Microservice for laboratory record document detection, OCR, field extraction, and confidence scoring.",
    version="2.1.0"
)

# Enable CORS for internal backend service communication
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

processor = DocumentProcessor()
ocr_pipeline = Phase71OCRPipeline()


def _validate_upload(file: UploadFile, data: bytes) -> None:
    ctype = (file.content_type or "").lower()
    fname = (file.filename or "").lower()
    valid_ext = fname.endswith((".jpg", ".jpeg", ".png", ".webp"))
    if ctype and ctype not in ALLOWED_IMAGE_MIMES and not (ctype.startswith("image/") and valid_ext):
        raise HTTPException(
            status_code=422,
            detail=f"Unsupported file type '{file.content_type}'. Expected PNG, JPEG, or WEBP."
        )
    if not ctype and not valid_ext:
        raise HTTPException(
            status_code=422,
            detail="Unsupported image format. Expected PNG, JPEG, or WEBP."
        )
    if len(data) == 0:
        raise HTTPException(status_code=422, detail="Uploaded image file is empty.")
    if len(data) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="Image size exceeds maximum limit of 15MB")


@app.get("/health")
async def health_check():
    provider = OCRFactory.get_provider()
    return {
        "status": "healthy",
        "service": "SecureLab AI Document Intelligence Service",
        "version": "2.1.0",
        "ocr_provider": getattr(provider, "name", "unknown"),
        "paddle_ocr_available": ocr_pipeline.paddle_engine.is_available(),
    }


@app.post("/analyze", response_model=AnalysisResponse)
async def analyze_document(
    file: UploadFile = File(...),
    ocr_engine: Optional[str] = Query(default="auto")
):
    """
    Analyze photograph or scan of a laboratory record page.
    Extracts student identity, experiment data, faculty mark, and signature presence.
    """
    # 1. Validate MIME type
    if not (file.content_type or "").startswith("image/"):
        raise HTTPException(
            status_code=422,
            detail=f"Unsupported file type '{file.content_type}'. Expected an image file (PNG, JPEG, WEBP)."
        )

    # 2. Read image content
    try:
        contents = await file.read()
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Failed to read uploaded file: {str(e)}")

    if len(contents) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="Image size exceeds maximum limit of 15MB")

    # 3. Execute document intelligence pipeline
    try:
        result = processor.process_image(contents, filename=file.filename or "record.png")
        return result
    except ValueError as ve:
        raise HTTPException(status_code=422, detail=str(ve))
    except Exception as e:
        raise HTTPException(
            status_code=500,
            detail=f"Internal document intelligence pipeline error: {str(e)}"
        )


@app.post("/ocr/process-image")
async def ocr_process_single_image(
    file: UploadFile = File(...),
    expected_doc_type: Optional[str] = Form(default=None),
    target_exp_no: Optional[int] = Form(default=None),
    save_processed: bool = Form(default=True),
):
    """
    Phase 7.1: Preprocess one uploaded image with OpenCV and extract structured OCR
    data using PaddleOCR (contents or endbox). Never overwrites the original image.
    """
    try:
        data = await file.read()
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Failed to read uploaded image: {str(e)}")

    _validate_upload(file, data)

    try:
        result = ocr_pipeline.process_single(
            image_bytes=data,
            expected_doc_type=expected_doc_type,
            target_exp_no=target_exp_no,
            prefix=expected_doc_type or "doc",
            save_processed=save_processed,
        )
        if result.get("processingStatus") == "failed" and result.get("error", "").lower().startswith(("invalid", "unsupported")):
            raise HTTPException(status_code=422, detail=result["error"])
        return result
    except HTTPException:
        raise
    except Exception as e:
        logger.error("OCR single image error: %s", e)
        return {
            "documentType": expected_doc_type or "unknown",
            "processingStatus": "failed",
            "warnings": [f"OCR processing failed: {str(e)}"],
            "error": str(e),
        }


@app.post("/ocr/process-pair")
async def ocr_process_pair(
    contents_image: UploadFile = File(...),
    endbox_image: UploadFile = File(...),
    target_exp_no: Optional[int] = Form(default=None),
    save_processed: bool = Form(default=True),
):
    """
    Phase 7.1: Preprocess both Contents and Endbox uploaded images with OpenCV
    and extract structured OCR information using PaddleOCR.
    """
    try:
        contents_bytes = await contents_image.read()
        endbox_bytes = await endbox_image.read()
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Failed to read uploaded images: {str(e)}")

    _validate_upload(contents_image, contents_bytes)
    _validate_upload(endbox_image, endbox_bytes)

    try:
        return ocr_pipeline.process_pair(
            contents_bytes=contents_bytes,
            endbox_bytes=endbox_bytes,
            target_exp_no=target_exp_no,
            save_processed=save_processed,
        )
    except Exception as e:
        logger.error("OCR pair upload error: %s", e)
        return {
            "success": False,
            "processingStatus": "failed",
            "ocrProvider": "PaddleOCR",
            "error": str(e),
        }


@app.post("/ocr/process-pair-paths")
async def ocr_process_pair_paths(body: OCRProcessPathRequest):
    """
    Phase 7.1: Preprocess and extract OCR data from two stored local filesystem image paths.
    """
    try:
        return ocr_pipeline.process_pair(
            contents_path=body.contents_path,
            endbox_path=body.endbox_path,
            target_exp_no=body.target_exp_no,
            save_processed=body.save_processed,
        )
    except Exception as e:
        logger.error("OCR pair paths error: %s", e)
        return {
            "success": False,
            "processingStatus": "failed",
            "ocrProvider": "PaddleOCR",
            "error": str(e),
        }


@app.post("/reuse/fingerprint")
async def reuse_fingerprint_upload(file: UploadFile = File(...)):
    """Phase 8: Compute perceptual, crop-invariant, layout, and ink descriptors from uploaded image."""
    try:
        data = await file.read()
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Failed to read uploaded image: {str(e)}")
    _validate_upload(file, data)
    try:
        return {"success": True, "data": compute_image_fingerprint(image_bytes=data)}
    except ValueError as ve:
        raise HTTPException(status_code=422, detail=str(ve))
    except Exception as e:
        logger.error("Reuse fingerprint upload error: %s", e)
        return {"success": False, "error": str(e)}


@app.post("/reuse/fingerprint-path")
async def reuse_fingerprint_path(body: ReuseFingerprintPathRequest):
    """Phase 8: Compute reuse fingerprint from a stored filesystem path (non-destructive)."""
    try:
        return {"success": True, "data": compute_image_fingerprint(image_path=body.image_path)}
    except ValueError as ve:
        return {"success": False, "error": str(ve)}
    except Exception as e:
        logger.error("Reuse fingerprint path error: %s", e)
        return {"success": False, "error": str(e)}


@app.post("/reuse/compare-paths")
async def reuse_compare_paths(body: ReuseComparePathsRequest):
    """Phase 8: Compute pairwise OpenCV block-grid + ORB region similarity and matched bounding boxes."""
    try:
        return {
            "success": True,
            "data": compare_image_regions(img1_path=body.image_path_1, img2_path=body.image_path_2),
        }
    except ValueError as ve:
        return {"success": False, "error": str(ve)}
    except Exception as e:
        logger.error("Reuse region compare error: %s", e)
        return {"success": False, "error": str(e)}

if __name__ == "__main__":
    import uvicorn
    uvicorn.run("app.main:app", host="0.0.0.0", port=8000, reload=True)
